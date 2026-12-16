import createQEMU from '/qemu/out.js';

const linux=new URLSearchParams(location.search).get('probe')==='linux';
const marker=linux?'UPSTREAM_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=':'UPSTREAM_QEMU_X86_BOOT_OK\n';
const result={stage:'starting',booted:false,errors:[],probe:linux?'linux-kernel-and-userspace':'bios-iso'};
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
  const files=linux?await Promise.all(['/linux/vmlinuz64','/linux/initrd.gz'].map(async n=>[n,await fetchBytes(n)])):[['/probe.iso',await fetchBytes('/probe.iso')]];
  // The upstream wasm32 backend initializes per-thread translation state only in MTTCG.
  // A one-vCPU guest must still use the MTTCG execution path.
  result.tcgThreadMode='multi';result.guestVcpus=1;
  result.stage='running';report();
  const mod=await createQEMU({
    pty:slave,
    arguments:['-M','pc','-m',linux?'256M':'64M','-smp','1','-accel','tcg,thread=multi,tb-size=64',
      '-display','none','-monitor','none','-parallel','none','-nic','none',
      '-no-reboot','-L','/rom',...(linux?
        ['-serial','file:/proof.log','-kernel','/linux/vmlinuz64','-initrd','/linux/initrd.gz',
         '-append','console=ttyS0,115200n8 rdinit=/upstream-probe-init panic=-1']:
        ['-serial','none','-boot','once=d','-debugcon','file:/proof.log',
         '-global','isa-debugcon.iobase=0xe9',
         '-drive','file=/probe.iso,format=raw,if=ide,index=2,media=cdrom,readonly=on'])],
    locateFile:n=>'/qemu/'+n,
    mainScriptUrlOrBlob:location.origin+'/qemu/out.js',
    preRun:[m=>{m.FS.mkdir('/rom');for(const [n,b] of roms)m.FS.writeFile('/rom/'+n,b);if(linux)m.FS.mkdir('/linux');for(const [n,b] of files)m.FS.writeFile(n,b);}],
    print:s=>console.log('QEMU:',s),
    printErr:s=>console.warn('QEMU:',s),
    onAbort:e=>fail('QEMU aborted: '+e)
  });
  result.moduleReady=true;report();
  const until=performance.now()+(linux?360000:180000);
  while(performance.now()<until&&result.stage!=='failed'){
    let proof='';
    try{proof=mod.FS.readFile('/proof.log',{encoding:'utf8'});}catch{}
    result.guestProof=proof.slice(linux?-4096:-512);
    if(linux?/UPSTREAM_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=[^\s]+\r?\n/.test(proof):proof.includes(marker)){result.booted=true;result.stage='passed';report();break;}
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  if(!result.booted)throw Error('No guest proof marker observed');
}catch(e){fail(e);}
