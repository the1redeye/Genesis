// Real compiled QEMU acceptance test: in-process or actual loopback providers.
// This test does not prove physically distributed CPU/RAM.
import createQEMU from '/qemu/out.js';
import {createSocketNodes,seedSocketMedia} from './socket-client.mjs';
const mode=new URLSearchParams(location.search).get('providers');
const socketMode=mode==='socket',localMode=mode==='local-control';
const marker='GENESIS_V146_BOOTED\n';
const report={stage:'start',booted:false,mailboxRequests:0,mailboxFailures:0,reads:0,readsAfterLoss:0,readProviderIds:[],replicasBefore:0,replicasAfterLoss:null,replicasAfterRepair:null,errors:[],cpuRamDistributed:false,linuxBooted:false,providerMode:localMode?'local-control':socketMode?'socket-processes':'in-process',terminatedProviderPids:[],readProvidersAfterLoss:[]};
window.genesisBootReport=report;
const status=document.querySelector('#status');
function display(){status.textContent=JSON.stringify(report,null,2);}
function fail(error){report.errors.push(redact(error?.stack||error));report.stage='failed';display();}
window.addEventListener('error',e=>fail(e.error||e.message));
window.addEventListener('unhandledrejection',e=>fail(e.reason));
let session,mod,terminal,restoreWorkerBridge;
const redact=s=>String(s).replace(/genesis-iso:\/\/[0-9a-f]{32}\//g,'genesis-iso://[session]/');
function diagnostics(){
  if(terminal)try{
    const b=terminal.buffer.active,lines=[];
    for(let i=Math.max(0,b.length-40);i<b.length;i++)lines.push(b.getLine(i)?.translateToString(true)||'');
    report.terminalTail=redact(lines.join('\n')).trim();
  }catch{}
  if(mod){
    try{report.driverTrace=mod.FS.readFile('/genesis-driver.log',{encoding:'utf8'}).slice(-8192);}catch{}
    try{report.fsEntries=mod.FS.readdir('/').slice(0,80);}catch{}
  }
}
try {
  if(!crossOriginIsolated)throw Error('Missing COOP/COEP isolation');
  // Match the upstream Emscripten PTY integration, even with no guest console.
  const terminalModule=await import('/vendor/xterm.js');
  const ptyModule=await import('/vendor/xterm-pty.js');
  const TerminalClass=globalThis.Terminal??terminalModule.Terminal??terminalModule.default?.Terminal;
  const openPTY=globalThis.openpty??ptyModule.openpty??ptyModule.default?.openpty;
  if(typeof TerminalClass!=='function'||typeof openPTY!=='function')throw Error('Pinned terminal runtime did not initialize');
  terminal=new TerminalClass({cols:80,rows:24});
  terminal.open(document.querySelector('#terminal'));
  const {master,slave}=openPTY();
  terminal.loadAddon(master);
  if(typeof slave?.onSignal!=='function')throw Error('PTY slave onSignal API missing');
  report.ptyReady=true;display();
  const response=await fetch('/fixtures/probe.iso');
  if(!response.ok)throw Error('Boot fixture download failed');
  const bytes=new Uint8Array(await response.arrayBuffer());
  let nodes;
  if(!localMode){
    const hash=await digest(bytes);
    const onRead=node=>{
      if(report.stage!=='qemu-running')return;
      if(!report.readProviderIds.includes(node.id))report.readProviderIds.push(node.id);
      if(report.replicasAfterLoss!==null&&!report.readProvidersAfterLoss.includes(node.id))report.readProvidersAfterLoss.push(node.id);
    };
    let controlToken;
    if(socketMode){
      const config=await fetch('/test-peer-config');
      if(!config.ok)throw Error('No socket provider configuration');
      const settings=await config.json();controlToken=settings.controlToken;
      nodes=createSocketNodes(settings,{onRead});
      await seedSocketMedia(nodes[0],hash,bytes);
    }else{
      nodes=Array.from({length:5},(_,i)=>{
        const cache=new BootCache();cache.enable(true);
        return {id:'provider-'+i,up:true,cache,live(){return this.up;},async call(op,p){
          assert(this.up,'provider offline');
          const value=await this.cache.handle(op,p);
          if(op==='isoRead')onRead(this);
          return value;
        }};
      });
      await nodes[0].cache.install(hash,bytes);
    }
    report.replicasBefore=(await repairBoot(nodes,hash)).ready;
    if(report.replicasBefore!==3)throw Error('Expected three ISO replicas');
    const api=createV144ISO({
      describe:async()=>{const ready=(await isoInventory(nodes,hash)).filter(n=>n.bytes);return {ready:ready.length,size:ready[0]?.bytes||0,sha256:hash};},
      read:(_id,h,o,n)=>readBoot(nodes,h,o,n)
    });
    const media=await api.open('qemu-boot-probe');
    let lossPromise=null;
    session=createGenesisISOMailbox({...media,async pread(offset,length){
      report.mailboxRequests++;report.lastMailboxRequest={offset,length};
      try{
        if(lossPromise)await lossPromise;
        const failedAlready=report.replicasAfterLoss!==null;
        const reply=await media.pread(offset,length);
        report.reads++;
        if(failedAlready)report.readsAfterLoss++;
        if(!lossPromise){
          lossPromise=(async()=>{
            if(socketMode){
              const killed=await fetch('/test-peer-failure',{method:'POST',headers:{'X-Genesis-Test-Control':controlToken}});
              if(!killed.ok)throw Error('Failed to terminate two real providers');
              const proof=await killed.json();
              if(proof.terminated.length!==2||proof.terminated[0]!==nodes[0].pid||proof.terminated[1]!==nodes[1].pid)
                throw Error('Wrong provider termination proof');
              report.terminatedProviderPids=proof.terminated;
              const dead=await Promise.allSettled(nodes.slice(0,2).map(n=>n.call('isoInfo',{hash})));
              if(dead.some(x=>x.status!=='rejected'))throw Error('Terminated provider still answered');
            }else{nodes[0].up=false;nodes[1].up=false;}
            report.replicasAfterLoss=(await isoInventory(nodes,hash)).filter(x=>x.bytes).length;
            if(report.replicasAfterLoss!==1)throw Error('Expected one surviving ISO replica');
          })();
          await lossPromise;
        }
        display();return reply;
      }catch(error){report.mailboxFailures++;report.lastMailboxError=redact(error?.message||error);display();throw error;}
    }});
  }
  // BIOS files only are copied to QEMU's virtual FS. The ISO itself is never
  // inserted into that FS; QEMU can obtain it only through genesis-iso:.
  // The separately reported local-control mode deliberately mounts the exact same ISO.
  const romNames=['bios-256k.bin','bios.bin','vgabios-stdvga.bin','vgabios.bin','kvmvapic.bin','linuxboot_dma.bin','efi-virtio.rom'];
  const roms=await Promise.all(romNames.map(async name=>{
    const r=await fetch('/qemu/rom/'+name);if(!r.ok)throw Error('Missing ROM '+name);
    return [name,new Uint8Array(await r.arrayBuffer())];
  }));
  const options={
    pty:slave,
    arguments:['-M','pc','-m','64M','-smp','1','-accel','tcg,thread=multi,tb-size=64',
       '-display','none','-monitor','none','-serial','none','-parallel','none','-nic','none',
       '-no-reboot','-L','/rom','-boot','once=d','-debugcon','file:/genesis-debug.log',
       '-global','isa-debugcon.iobase=0xe9',
       '-drive',localMode?'file=/probe.iso,format=raw,if=ide,index=2,media=cdrom,readonly=on':
         'file.driver=genesis-iso,file.filename='+session.uri+',format=raw,if=ide,index=2,media=cdrom,readonly=on'],
    locateFile:(name)=>'/qemu/'+name,
    mainScriptUrlOrBlob:location.origin+'/qemu/out.js',
    preRun:[mod=>{mod.FS.mkdir('/rom');for(const [name,data] of roms)mod.FS.writeFile('/rom/'+name,data);if(localMode)mod.FS.writeFile('/probe.iso',bytes);}],
    print:s=>console.log('QEMU:',redact(s)),
    printErr:s=>console.warn('QEMU:',redact(s)),
    onExit:code=>{report.moduleExitCode=code;diagnostics();if(!report.booted)fail('QEMU exited before guest proof: '+code);},
    onAbort:reason=>fail('QEMU aborted: '+reason)
  };
  // Upstream wasm32 initializes per-thread translation state only in MTTCG.
  // Use MTTCG even though this first probe has exactly one guest vCPU.
  report.tcgThreadMode='multi';report.guestVcpus=1;
  report.stage='qemu-running';display();
  if(!localMode)restoreWorkerBridge=installGenesisISOWorkerBridge();
  mod=await createQEMU(options);
  report.moduleReady=true;display();
  const deadline=performance.now()+180000;
  while(performance.now()<deadline && report.stage!=='failed'){
    let debug='';
    try{debug=mod.FS.readFile('/genesis-debug.log',{encoding:'utf8'});}catch{}
    report.guestProof=debug.slice(-512);
    diagnostics();
    if(debug.includes(marker)){
      if(localMode){report.booted=true;report.stage='passed';break;}
      // The distinct local control must never be mounted in a Genesis acceptance run.
      if(mod.FS.readdir('/').includes('probe.iso'))throw Error('Genesis mode unexpectedly contains a local ISO');
      if(report.readsAfterLoss<1||report.replicasAfterLoss!==1)throw Error('Booted without proving post-failover media reads');
      if(!report.readProvidersAfterLoss.includes('provider-2'))throw Error('No verified read from surviving provider');
      if(socketMode&&report.terminatedProviderPids.length!==2)throw Error('No actual process termination proof');
      report.replicasAfterRepair=(await repairBoot(nodes,hash)).ready;
      if(report.replicasAfterRepair!==3)throw Error('ISO replica rebuild failed');
      report.booted=true;report.stage='passed'; break;
    }
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  diagnostics();
  if(report.stage!=='passed')throw Error('QEMU guest proof marker not observed');
  display();
} catch(e){diagnostics();fail(redact(e?.stack||e));}
finally{session?.close();restoreWorkerBridge?.();}
