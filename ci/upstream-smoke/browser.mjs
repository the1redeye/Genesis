import createQEMU from '/qemu/out.js';

const marker='UPSTREAM_QEMU_X86_BOOT_OK\n';
const result={stage:'starting',booted:false,errors:[]};
window.upstreamBoot=result;
const report=()=>document.querySelector('pre').textContent=JSON.stringify(result,null,2);
const fail=e=>{result.errors.push(String(e?.stack||e));result.stage='failed';report();};
window.addEventListener('error',e=>fail(e.error||e.message));
window.addEventListener('unhandledrejection',e=>fail(e.reason));
async function fetchBytes(url){
  const r=await fetch(url);
  if(!r.ok)throw Error('Missing '+url+' status '+r.status);
  return new Uint8Array(await r.arrayBuffer());
}

try{
  if(!crossOriginIsolated)throw Error('Missing COOP/COEP');
  // Match upstream's pinned Emscripten PTY integration.
  const terminalModule=await import('/vendor/xterm.js');
  const ptyModule=await import('/vendor/xterm-pty.js');
  const TerminalClass=globalThis.Terminal??terminalModule.Terminal??terminalModule.default?.Terminal;
  const openPTY=globalThis.openpty??ptyModule.openpty??ptyModule.default?.openpty;
  if(typeof TerminalClass!=='function'||typeof openPTY!=='function')throw Error('Pinned terminal runtime did not initialize');
  const terminal=new TerminalClass({cols:80,rows:24});
  terminal.open(document.querySelector('#terminal'));
  const {master,slave}=openPTY();
  terminal.loadAddon(master);
  if(typeof slave?.onSignal!=='function')throw Error('PTY slave onSignal API missing');
  result.ptyReady=true;
  const names=['bios-256k.bin','bios.bin','vgabios-stdvga.bin','vgabios.bin','kvmvapic.bin','linuxboot_dma.bin','efi-virtio.rom'];
  const roms=await Promise.all(names.map(async n=>[n,await fetchBytes('/qemu/rom/'+n)]));
  const iso=await fetchBytes('/probe.iso');
  // The upstream wasm32 backend initializes per-thread translation state only in MTTCG.
  // A one-vCPU guest must still use the MTTCG execution path.
  result.tcgThreadMode='multi';result.guestVcpus=1;
  result.stage='running';report();
  const mod=await createQEMU({
    pty:slave,
    arguments:['-M','pc','-m','64M','-smp','1','-accel','tcg,thread=multi,tb-size=64',
      '-display','none','-monitor','none','-serial','none','-parallel','none','-nic','none',
      '-no-reboot','-L','/rom','-boot','once=d','-debugcon','file:/proof.log',
      '-global','isa-debugcon.iobase=0xe9',
      '-drive','file=/probe.iso,format=raw,if=ide,index=2,media=cdrom,readonly=on'],
    locateFile:n=>'/qemu/'+n,
    mainScriptUrlOrBlob:location.origin+'/qemu/out.js',
    preRun:[m=>{m.FS.mkdir('/rom');for(const [n,b] of roms)m.FS.writeFile('/rom/'+n,b);m.FS.writeFile('/probe.iso',iso);}],
    print:s=>console.log('QEMU:',s),
    printErr:s=>console.warn('QEMU:',s),
    onAbort:e=>fail('QEMU aborted: '+e)
  });
  result.moduleReady=true;report();
  const until=performance.now()+180000;
  while(performance.now()<until&&result.stage!=='failed'){
    let proof='';
    try{proof=mod.FS.readFile('/proof.log',{encoding:'utf8'});}catch{}
    result.guestProof=proof.slice(-512);
    if(proof.includes(marker)){result.booted=true;result.stage='passed';report();break;}
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!result.booted)throw Error('No guest proof marker observed');
}catch(e){fail(e);}
