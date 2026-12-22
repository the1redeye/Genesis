import {cpuMemory,receipt} from './hardware.mjs';
import {pair} from '/genesis-net/pair.mjs';
import {guestHTTP} from '/genesis-ram/guest-http.mjs';
// Real compiled QEMU acceptance test: in-process or actual loopback providers.
// This test does not prove physically distributed CPU/RAM.
import createQEMU from '/qemu/out.js';
import {createSocketNodes,seedSocketMedia} from './socket-client.mjs';
import {readLinuxProof,requireStorageBootProof,requireRepairHeartbeat} from './boot-proof.mjs';
const params=new URLSearchParams(location.search);
const mode=params.get('providers'),writableMode=params.get('guest')==='linux-disk';
const distributedMode=params.get('fabric')==='cpu-ram';
const interactiveMode=params.get('interactive')==='1';
const linuxMode=params.get('guest')==='linux'||writableMode||distributedMode;
const fixtureBase=writableMode?'/fixtures-writable/':'/fixtures/';
const fixtureName=linuxMode?'genesis-linux.iso':'probe.iso';
const standaloneMode=mode==='standalone';
const socketMode=mode==='socket',localMode=mode==='local-control';
const marker='GENESIS_V146_BOOTED\n';
const report={stage:'start',booted:false,mailboxRequests:0,mailboxFailures:0,reads:0,readsAfterLoss:0,readProviderIds:[],replicasBefore:0,replicasAfterLoss:null,replicasAfterRepair:null,errors:[],cpuRamDistributed:false,linuxBooted:false,ramBackend:'local-qemu',cpuBackend:'local-qemu-tcg',peerKind:'simulated-workers',guestSwapIsPhysicalRam:false,recoveryMode:'none',providerMode:standaloneMode?'standalone':localMode?'local-control':socketMode?'socket-processes':'in-process',terminatedProviderPids:[],readProvidersAfterLoss:[]};
Object.assign(report,{guestMode:linuxMode?'linux':'bios',guestBootObserved:false,readBytes:0,readBytesAfterLoss:0,heartbeatBeforeRepair:null,heartbeatAtRepairCompletion:null,heartbeatAfterRepair:null});
window.genesisBootReport=report;
const status=document.querySelector('#status');
function display(){status.textContent=JSON.stringify(report,null,2);window.genesisRenderConsole?.(report);}
function fail(error){report.errors.push(redact(error?.stack||error));report.stage='failed';display();}
window.addEventListener('error',e=>fail(e.error||e.message));
window.addEventListener('unhandledrejection',e=>fail(e.reason));
let network,pinnedControl,swapPool,rtcPool,swap,swapDevice,span,ramProbe,session,mod,terminal,restoreWorkerBridge,writableProbe,restoreDiskBridge,ramFabric,cpuFabric,ramMailbox,cpuMailbox,restoreRamBridge,restoreCpuBridge,serialShown=0;
const redact=s=>String(s).replace(/genesis-(iso|disk):\/\/[0-9a-f]{32}\//g,'genesis-$1://[session]/');
function diagnostics(){
  if(terminal)try{
    const b=terminal.buffer.active,lines=[];
    for(let i=Math.max(0,b.length-40);i<b.length;i++)lines.push(b.getLine(i)?.translateToString(true)||'');
    report.terminalTail=redact(lines.join('\n')).trim();
  }catch{}
  if(mod){
    try{report.driverTrace=mod.FS.readFile('/genesis-driver.log',{encoding:'utf8'}).slice(-8192);}catch{}
    try{report.abortLog=mod.FS.readFile('/genesis-abort.log',{encoding:'utf8'}).slice(-800);console.log('GENESIS_ABORT_LOG', report.abortLog);}catch{}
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
  const response=await fetch(fixtureBase+fixtureName);
  if(!response.ok)throw Error('Boot fixture download failed');
  const bytes=new Uint8Array(await response.arrayBuffer());
  // The committed image hash must remain in scope until replica repair finishes.
  const hash=await digest(bytes);
  report.isoBytes=bytes.length;report.isoSha256=hash;
  if(standaloneMode){
    // Local inventory is required to boot. A missing inventory endpoint falls
    // back to the browser's own view of this device. Discovery is not started here.
    let hardware=null;
    try{
      const inventory=await fetch('/local-hardware');
      if(inventory.ok)hardware=await inventory.json();
    }catch{}
    if(!hardware){
      hardware={
        source:'local-device',provider:'local',
        cpu:{vcpus:navigator.hardwareConcurrency||1,model:'browser'},
        ram:{bytes:(navigator.deviceMemory||1)*1024*1024*1024,freeBytes:(navigator.deviceMemory||1)*1024*1024*1024},
        storage:{bytes:0,freeBytes:1},
        gpu:{available:false,adapters:[],guestDisplay:'qemu-stdvga'},
        network:{interfaces:[],externalInterfaces:0,available:typeof navigator.onLine==='boolean'}
      };
    }
    if(!(hardware.cpu?.vcpus>=1)||!(hardware.ram?.bytes>=256*1024*1024))
      throw Error('Local device cannot host the guest VM');
    report.hardware=hardware;
    report.operation='standalone';
    report.peersRequired=false;
    report.discoveryStarted=false;
    report.guestRebooted=false;
    window.genesisLocalHardware=hardware;
    window.genesisStartDiscovery=async(trackerUrl,key)=>{
      if(report.discoveryStarted)return report.collective;
      const {joinSwarm}=await import('/devices/swarm.mjs');
      const {createCollective}=await import('/devices/collective.mjs');
      const collective=createCollective({machineId:'local',key,hardware});
      const swarm=await joinSwarm({
        trackerUrl,intervalMs:1000,enrollKey:key,
        advertisement:{machineId:'local',region:'local',cpu:true,ram:true,storage:true,latencyMs:1,stability:1,physical:false}
      });
      report.discoveryStarted=true;
      report.discoveryError='';
      report.collective=collective.snapshot();
      display();
      window.genesisSwarm=swarm;
      window.genesisCollective=collective;
      // Enrollment continues in the background. Guest execution does not wait for it.
      const watch=async()=>{
        while(window.genesisSwarm===swarm){
          for(const peer of swarm.seen()){
            if(!swarm.links().some(link=>link.peerId===peer.peerId)){
              try{await swarm.openPeer(peer.peerId);}catch{}
            }
          }
          for(const link of swarm.links()){
            const id=link.advertisement?.machineId;
            if(!id||id==='local'||collective.snapshot().enrolled.some(peer=>peer.machineId===id))continue;
            if(collective.snapshot().rejected.includes(id))continue;
            try{await collective.enroll(swarm,link,key);}catch{}
          }
          for(const peer of collective.snapshot().enrolled){
            const link=swarm.links().find(item=>item.advertisement?.machineId===peer.machineId);
            if(!link||link.channel?.readyState==='closed'){
              try{await window.genesisDetachProvider?.(peer.machineId);}catch(error){report.hotAddError=String(error?.message||error);}
              try{collective.drop(peer.machineId);}catch{}
              continue;
            }
            if((report.hotAdded||[]).length)continue;
            if(report.hotAddBusy)continue;
            report.hotAddBusy=true;
            try{await window.genesisAttachProvider(peer.machineId,swarm);}
            catch(error){report.hotAddError=String(error?.message||error);}
            finally{report.hotAddBusy=false;}
          }
          report.collective=collective.snapshot();
          report.operation=report.collective.mode;
          report.collectiveKey=key;
          await new Promise(resolve=>setTimeout(resolve,300));
        }
      };
      void watch();
      return report.collective;
    };
    if(params.get('tracker')&&params.get('key')){
      void window.genesisStartDiscovery(params.get('tracker'),params.get('key')).catch(error=>{
        report.discoveryError=String(error?.message||error);
      });
    }
  }
  if(linuxMode){
    const r=await fetch(fixtureBase+'genesis-linux.json');
    if(!r.ok)throw Error('Missing Linux ISO manifest');
    const manifest=await r.json();
    if(manifest.iso_bytes!==bytes.length||manifest.iso_sha256!==hash||
       manifest.native_control_passed!==true||manifest.source_sha256!=='774a47b91d1dc8a20fbd8b9b7570aaa3e770752a79f91220a6b85cc654e82ad6')
      throw Error('Linux fixture failed pinned media/native control verification');
    if(writableMode&&(!manifest.writable_probe||manifest.writable_native_control_passed!==true))
      throw Error('Writable guest fixture not natively verified');
    report.fixtureNativeControl=true;
    report.expectedKernel=manifest.kernel;
  }
  let nodes;
  if(!localMode){
    const onRead=node=>{
      if(report.stage!=='qemu-running')return;
      if(!report.readProviderIds.includes(node.id))report.readProviderIds.push(node.id);
      if(report.replicasAfterLoss!==null&&report.replicasAfterRepair===null&&!report.readProvidersAfterLoss.includes(node.id))report.readProvidersAfterLoss.push(node.id);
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
        report.reads++;report.readBytes+=reply.length;
        if(failedAlready){report.readsAfterLoss++;report.readBytesAfterLoss+=reply.length;}
        if(!standaloneMode&&!lossPromise){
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
              // The test harness has independently proved these PIDs exited.
              // Avoid thousands of needless connection attempts during Linux boot.
              for(const node of nodes.slice(0,2))node.live=()=>false;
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
  if(writableMode){
    if(!socketMode)throw Error('Writable acceptance requires socket-connected ISO and disk providers');
    const {prepareWritableProbe}=await import('/storage/qemu/writable-acceptance.mjs');
    writableProbe=await prepareWritableProbe();
    report.writable=writableProbe.report;
    const {attachVolatileDevice}=await import('/storage/qemu/disk-mailbox.mjs');
    const {swapBackend}=await import('/genesis-ram/swap.mjs');
    const {connectPool}=await import('/genesis-rtc/transport.mjs');
    swapPool=await connectPool(await window.swapRtcIds(),window.swapRtcSignal,window.swapRtcDrop);
    swap=swapBackend(swapPool.peers,swapPool.kill,report,params.get('loss')==='write'?'inflight':'read');
    report.swap.rtc=swapPool.stats;
    swapDevice=attachVolatileDevice(swap.size,swap.transfer);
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
    arguments:['-M','pc',...cpuMemory(params,linuxMode),'-accel','tcg,thread=multi,tb-size=64',
       '-display','none','-monitor','none','-serial',linuxMode?'file:/genesis-debug.log':'none','-parallel','none','-nic','none',
       '-no-reboot','-L','/rom','-boot','once=d',
       ...(!linuxMode?['-debugcon','file:/genesis-debug.log','-global','isa-debugcon.iobase=0xe9']:[]),
       '-drive',localMode?'file=/'+fixtureName+',format=raw,if=ide,index=2,media=cdrom,readonly=on':
         'file.driver=genesis-iso,file.filename='+session.uri+',format=raw,if=ide,index=2,media=cdrom,readonly=on',
       ...(writableMode?['-drive','file.driver=genesis-disk,file.filename='+writableProbe.uri+',format=raw,if=ide,index=0,media=disk,cache=writeback',
         '-drive','file.driver=genesis-disk,file.filename='+swapDevice.uri+',format=raw,if=ide,index=1,media=disk,cache=writeback']:[])],
    locateFile:(name)=>'/qemu/'+name,
    mainScriptUrlOrBlob:location.origin+'/qemu/out.js',
    preRun:[mod=>{mod.FS.mkdir('/rom');for(const [name,data] of roms)mod.FS.writeFile('/rom/'+name,data);if(localMode)mod.FS.writeFile('/'+fixtureName,bytes);
      if(distributedMode||standaloneMode)mod.FS.writeFile('/genesis-fabric.cfg','ram='+ramMailbox.token+'\ncpu='+cpuMailbox.token+'\npages=65536\n');}],
    print:s=>console.log('QEMU:',redact(s)),
    printErr:s=>console.warn('QEMU:',redact(s)),
    onExit:code=>{report.moduleExitCode=code;diagnostics();if(!report.booted)fail('QEMU exited before guest proof: '+code);},
    onAbort:reason=>fail('QEMU aborted: '+reason)
  };
  // Upstream wasm32 initializes per-thread translation state only in MTTCG.
  // Use MTTCG even though this first probe has exactly one guest vCPU.
  report.tcgThreadMode='multi';report.guestVcpus=1;
  report.stage='qemu-running';display();
  if(linuxMode&&typeof globalThis.Worker==="function"){
    const {installSpan,liveProbe}=await import('/genesis-ram/live.mjs');
    span=installSpan();
    if(writableMode&&params.get('loss')==='write'){
      const {connectPool}=await import('/genesis-rtc/transport.mjs');
      const ids=await window.rtcIds();
      rtcPool=await connectPool(ids,window.rtcSignal,window.rtcDrop);
      ramProbe=liveProbe(ids.map(sessionId=>({sessionId})),rtcPool.kill,report,rtcPool.peers,control=>{pinnedControl=control;});
      report.ram.rtc=rtcPool.stats;
    }else if(writableMode)ramProbe=liveProbe(await window.ramEndpoints(),window.loseRamPeers,report);
  }
  if(standaloneMode){
    if(writableMode)throw Error('Standalone boot uses the local Linux ISO');
    const {startPhysicalRamFabric,createGenesisRamMailbox,installGenesisRamWorkerBridge}=await import('/genesis-ram/qemu-mailbox.mjs');
    const {startCpuFabric,createGenesisCpuMailbox,installGenesisCpuWorkerBridge}=await import('/genesis-cpu/qemu-mailbox.mjs');
    ramFabric=startPhysicalRamFabric(65536);
    cpuFabric=startCpuFabric();
    ramMailbox=createGenesisRamMailbox(ramFabric.memory,report);
    cpuMailbox=createGenesisCpuMailbox(cpuFabric.fabric,report);
    restoreRamBridge=installGenesisRamWorkerBridge();
    restoreCpuBridge=installGenesisCpuWorkerBridge();
    report.ramBackend='genesis-provider-cache';
    report.cpuBackend='provider-executed-tcg';
    report.peerKind='local-device';
    report.localProvider=true;
    report.cpuExecutionHost='local-device';
    report.physicalNetworkPeers=false;
    window.genesisAttachProvider=async(machineId,swarm)=>{
      const link=swarm.links().find(item=>item.advertisement?.machineId===machineId);
      if(!link)throw Error('Provider link missing');
      const ramChannel=await swarm.openRam(link.peerId);
      const {createChannelMemoryPeer,createChannelStoragePeer}=await import('/devices/shard-link.mjs');
      const memoryPeer=createChannelMemoryPeer({id:machineId,channel:ramChannel});
      const ram=await ramFabric.memory.replaceOne(4,memoryPeer);
      const storageChannel=await swarm.openStorage(link.peerId);
      const storagePeer=createChannelStoragePeer({id:machineId,channel:storageChannel});
      const checkpoint=cpuFabric.fabric.epoch()?await cpuFabric.fabric.restore():null;
      const cpuPeer={
        id:'cpu-peer-3',machineId,up:true,
        live(){return this.up&&storageChannel.readyState==='open';},
        stop(){this.up=false;},
        async commit(epoch,bytes){
          const hash=await digest(bytes);
          await storagePeer.put(hash,bytes);
          this.epochValue=epoch;this.hash=hash;this.bytes=bytes.length;
        },
        async latest(){
          const bytes=await storagePeer.get(this.hash);
          return {epoch:this.epochValue,bytes};
        },
        epoch(){return this.epochValue||0;}
      };
      const cpu=await cpuFabric.fabric.adopt(cpuPeer,'cpu-peer-2');
      if(checkpoint){
        const stored=await cpuPeer.latest();
        if(stored.epoch!==checkpoint.epoch||stored.bytes.length!==checkpoint.bytes.length)
          throw Error('Hot-added CPU provider did not keep the checkpoint');
      }
      const isoChunk=bytes.subarray(0,Math.min(bytes.length,12288));
      const isoHash=await digest(isoChunk);
      await storagePeer.put(isoHash,isoChunk);
      const isoBack=await storagePeer.get(isoHash);
      if(isoBack.length!==isoChunk.length||isoBack.some((byte,index)=>byte!==isoChunk[index]))
        throw Error('Hot-added storage provider did not return the boot media chunk');
      const attached={
        machineId,
        ramPages:ram.pages,
        ramProvider:ram.provider,
        cpuProvider:cpu.provider,
        cpuEpoch:cpu.epoch,
        cpuCheckpointBytes:checkpoint?checkpoint.bytes.length:0,
        storageBytes:isoBack.length,
        storageReads:1
      };
      report.hotAdded=(report.hotAdded||[]).filter(item=>item.machineId!==machineId).concat(attached);
      report.remoteRamPages=ram.pages;
      report.remoteCpuEpoch=cpu.epoch;
      report.remoteStorageReads=(report.remoteStorageReads||0)+1;
      display();
      return attached;
    };
    window.genesisDetachProvider=async machineId=>{
      if(!(report.hotAdded||[]).some(item=>item.machineId===machineId))return null;
      const {createMemoryPeer}=await import('/genesis-ram/physical.mjs');
      const {createCpuPeer}=await import('/genesis-cpu/fabric.mjs');
      const ram=await ramFabric.memory.replaceOne(4,createMemoryPeer('ram-peer-6'));
      const cpu=await cpuFabric.fabric.adopt(createCpuPeer('cpu-peer-2'),'cpu-peer-3');
      report.hotAdded=(report.hotAdded||[]).filter(item=>item.machineId!==machineId);
      report.localProviderRestored={machineId,ramPages:ram.pages,cpuEpoch:cpu.epoch,owner:cpu.owner};
      display();
      return report.localProviderRestored;
    };
  }
  if(distributedMode){
    if(localMode||writableMode)throw Error('Distributed CPU/RAM acceptance uses the Linux ISO storage path');
    const {startPhysicalRamFabric,createGenesisRamMailbox,installGenesisRamWorkerBridge}=await import('/genesis-ram/qemu-mailbox.mjs');
    const {startCpuFabric,createGenesisCpuMailbox,installGenesisCpuWorkerBridge}=await import('/genesis-cpu/qemu-mailbox.mjs');
    if(params.get('browserRam')==='1'){
      const tracker=params.get('tracker');
      if(!tracker)throw Error('Browser RAM needs a tracker URL');
      const {joinSwarm}=await import('/devices/swarm.mjs');
      const {connectBrowserRam}=await import('/devices/browser-ram.mjs');
      const swarm=await joinSwarm({
        trackerUrl:tracker,intervalMs:4000,
        advertisement:{machineId:'linux-host',region:'west',cpu:true,ram:false,storage:false,latencyMs:1,stability:1,physical:false}
      });
      ramFabric=await connectBrowserRam(swarm,{pageCount:65536,need:7,timeoutMs:30000});
      ramFabric.swarm=swarm;
      report.peerKind='browser-webrtc-providers';
      report.physicalNetworkPeers=false;
      report.browserRamPlacement=ramFabric.placement;
      report.cpuExecutionHost='local-qemu-provider';
    }else if(params.get('remote')==='1'){
      const coordinator=params.get('coordinator');
      const enrollToken=params.get('enrollToken');
      const providerToken=params.get('providerToken');
      if(!coordinator||!enrollToken||!providerToken)throw Error('Remote RAM needs a coordinator, enrollment token and provider token');
      const listed=await fetch(coordinator.replace(/\/$/,'')+'/v1/providers',{headers:{authorization:'Bearer '+enrollToken}});
      if(!listed.ok)throw Error('Remote provider directory unavailable');
      const directory=await listed.json();
      const {startRemoteRamFabric}=await import('/devices/remote-fabric.mjs');
      ramFabric=startRemoteRamFabric(directory.providers,providerToken,65536);
      report.peerKind=directory.physicalNetworkPeers?'remote-ram-physical-candidates':'remote-ram-processes';
      report.physicalNetworkPeers=directory.physicalNetworkPeers===true;
      report.cpuExecutionHost='local-qemu-provider';
    }else{
      ramFabric=startPhysicalRamFabric(65536);
      report.peerKind=socketMode?'simulated-socket-and-workers':'simulated-workers';
      report.physicalNetworkPeers=false;
    }
    cpuFabric=startCpuFabric();
    ramMailbox=createGenesisRamMailbox(ramFabric.memory,report);
    cpuMailbox=createGenesisCpuMailbox(cpuFabric.fabric,report);
    restoreRamBridge=installGenesisRamWorkerBridge();
    restoreCpuBridge=installGenesisCpuWorkerBridge();
    report.ramBackend='genesis-provider-cache';
    report.cpuBackend='provider-executed-tcg';
    report.guestSwapIsPhysicalRam=false;
  }
  if(!localMode)restoreWorkerBridge=installGenesisISOWorkerBridge();
  if(writableProbe)restoreDiskBridge=writableProbe.install();
  if(params.get('managed')==='1')report.hardware=receipt(params,options.arguments);
  mod=await createQEMU(options);
  report.moduleReady=true;display();
  const deadline=performance.now()+(writableMode?2400000:distributedMode||standaloneMode?1200000:linuxMode?600000:180000);
  let repairCompleted=false,repairTask=null,repairStartedAt=0;
  const readGuest=()=>{try{return mod.FS.readFile('/genesis-debug.log',{encoding:'utf8'});}catch{return '';}};
  const rtcConnectionState=()=>{
    try{
      return {
        ram:rtcPool?.peers?.map(p=>p.connectionState?.()||p.stats)||report.ram?.rtc||null,
        swap:swapPool?.peers?.map(p=>p.connectionState?.()||p.stats)||report.swap?.rtc||null,
        capacityPending:report.capacity?.pendingSlots??null,
        capacityRepaired:report.capacity?.repaired??null
      };
    }catch{return null;}
  };
  const logRepair=(extra={})=>{
    let heartbeats=report.heartbeatCount??0;
    try{if(linuxMode)heartbeats=readLinuxProof(readGuest()).heartbeats||heartbeats;}catch{}
    const payload={
      stage:report.stage,
      heartbeats,
      replicasAfterRepair:report.replicasAfterRepair,
      repair:report.repairProgress||null,
      outstanding:rtcConnectionState(),
      ...extra
    };
    report.lastRepairLog=payload;
    console.log('GENESIS_REPAIR_PROGRESS',JSON.stringify(payload));
  };
  const linuxProof=debug=>{
    const proof=readLinuxProof(debug);
    if(proof.invalid)throw Error('Invalid or restarted Linux guest heartbeat');
    if(debug.includes('Kernel panic'))throw Error('Guest kernel panic: '+(debug.slice(debug.lastIndexOf('Kernel panic'), debug.lastIndexOf('Kernel panic')+180)));
    if(proof.marker&&proof.kernel!==report.expectedKernel)throw Error('Guest kernel differs from native-tested fixture');
    report.guestKernel=proof.kernel;report.heartbeatCount=proof.heartbeats;
    report.guestProof=proof.marker||'';
    report.serialTail=debug.slice(-4096);
    try{
      const cpuLog=mod.FS.readFile('/genesis-local-cpu.log');
      report.localCpuBytes=cpuLog.length;
      report.localCpuTail=(typeof cpuLog==='string'?cpuLog:new TextDecoder().decode(cpuLog)).slice(-4000);
    }catch{report.localCpuTail='';report.localCpuBytes=-1;}
    return proof;
  };
  while(performance.now()<deadline && report.stage!=='failed'){
    const debug=readGuest();
    if(debug.length>serialShown){
      try{terminal.write(debug.slice(serialShown).replace(/\n/g,'\r\n'));}catch{}
      serialShown=debug.length;
    }
    try{report.localCpuBytes=mod.FS.readFile('/genesis-local-cpu.log').length;}catch{report.localCpuBytes=-1;}
    const proof=linuxMode?linuxProof(debug):null;
    if(!linuxMode)report.guestProof=debug.slice(-512);
    diagnostics();
    if(linuxMode?proof.ready:debug.includes(marker)){
      report.guestBootObserved=true;
      if(linuxMode)report.linuxBooted=true;
      if(standaloneMode){
        if(proof.ready&&!(report.ramCommits>0)){
          const channel=await import('/genesis-ram/qemu-mailbox.mjs');
          if(channel.fabricCommand&&!report.writebackStarted){
            report.writebackStarted=true;
            channel.bindFabricCommand(channel.fabricCommand);
            channel.storeFabricCommand(0,1);
          }
        }
        if(standaloneMode){
          const channel=await import('/genesis-ram/qemu-mailbox.mjs');
          report.liveDiag=channel.readFabricCounters();
        }
        const fabricReady=(report.reads>0)&&(report.ramFills||0)>0&&(report.ramCommits||0)>0&&(report.cpuGrants||0)>0;
        if(!proof.ready||!fabricReady){
          display();
          await new Promise(resolve=>setTimeout(resolve,200));
          continue;
        }
        report.booted=true;report.stage='passed';
        report.standaloneBootWithoutPeers=report.discoveryStarted!==true;
        report.cpuRamDistributed=true;
        display();
        if(!report.discoveryAttempted){
          report.discoveryAttempted=true;
          const key=params.get('key')||sessionStorage.getItem('genesis-collective-key')||[...crypto.getRandomValues(new Uint8Array(12))].map(b=>b.toString(16).padStart(2,'0')).join('');
          sessionStorage.setItem('genesis-collective-key',key);
          const tracker=params.get('tracker')||((location.protocol==='https:'?'wss://':'ws://')+location.host+'/tracker');
          report.collectiveKey=key;
          report.joinUrl=location.origin+'/devices/provider.html?machine=peer&region=remote&cpu=1&ram=1&storage=1&key='+encodeURIComponent(key)+'&tracker='+encodeURIComponent(tracker);
          void (async()=>{
            const reachable=await new Promise(resolve=>{
              let socket;
              const timer=setTimeout(()=>{try{socket?.close();}catch{} resolve(false);},1500);
              try{
                socket=new WebSocket(tracker);
                socket.addEventListener('open',()=>{clearTimeout(timer);socket.close();resolve(true);});
                socket.addEventListener('error',()=>{clearTimeout(timer);resolve(false);});
              }catch{clearTimeout(timer);resolve(false);}
            });
            if(!reachable){report.discoveryError='No tracker is reachable. Genesis stays standalone.';display();return;}
            try{await window.genesisStartDiscovery(tracker,key);}
            catch(error){report.discoveryError=String(error?.message||error);display();}
          })();
        }
        await new Promise(resolve=>setTimeout(resolve,200));
        continue;
      }
      if(localMode){
        report.booted=true;report.stage='passed';
        if(standaloneMode)report.standaloneBootWithoutPeers=report.discoveryStarted!==true;
        display();
        if(!standaloneMode)break;
        // Discovery starts only after the local guest is running, and it never
        // blocks heartbeat sampling. A missing tracker leaves Genesis standalone.
        if(!report.discoveryAttempted){
          report.discoveryAttempted=true;
          const key=params.get('key')||sessionStorage.getItem('genesis-collective-key')||[...crypto.getRandomValues(new Uint8Array(12))].map(b=>b.toString(16).padStart(2,'0')).join('');
          sessionStorage.setItem('genesis-collective-key',key);
          const tracker=params.get('tracker')||((location.protocol==='https:'?'wss://':'ws://')+location.host+'/tracker');
          report.collectiveKey=key;
          report.joinUrl=location.origin+'/devices/provider.html?machine=peer&region=remote&cpu=1&ram=1&storage=1&key='+encodeURIComponent(key)+'&tracker='+encodeURIComponent(tracker);
          void (async()=>{
            const reachable=await new Promise(resolve=>{
              let socket;
              const timer=setTimeout(()=>{try{socket?.close();}catch{} resolve(false);},1500);
              try{
                socket=new WebSocket(tracker);
                socket.addEventListener('open',()=>{clearTimeout(timer);socket.close();resolve(true);});
                socket.addEventListener('error',()=>{clearTimeout(timer);resolve(false);});
              }catch{clearTimeout(timer);resolve(false);}
            });
            if(!reachable){report.discoveryError='No tracker is reachable. Genesis stays standalone.';display();return;}
            try{await window.genesisStartDiscovery(tracker,key);}
            catch(error){report.discoveryError=String(error?.message||error);display();}
          })();
        }
        // Keep sampling the guest heartbeat after standalone boot so later
        // discovery and hot-add can prove the same guest stayed alive.
        await new Promise(resolve=>setTimeout(resolve,200));
        continue;
      }
      // Repair is deliberately delayed until userspace has booted on one replica.
      // Drive it cooperatively so guest heartbeats keep advancing during the copy.
      if(!repairCompleted){
        requireStorageBootProof(report,mod.FS.readdir('/'),{socketMode});
        if(!repairTask){
          if(linuxMode)report.heartbeatBeforeRepair=proof.heartbeats;
          report.stage='repairing';repairStartedAt=performance.now();display();
          repairTask=repairBoot(nodes,hash,{
            onProgress:progress=>{
              report.repairProgress={...progress,elapsedMs:Math.round(performance.now()-repairStartedAt)};
              logRepair();
            }
          }).then(result=>{
            report.repairProgress={...(report.repairProgress||{}),phase:'awaiting-sample',elapsedMs:Math.round(performance.now()-repairStartedAt)};
            return result;
          });
        }
        const settled=await Promise.race([
          repairTask.then(result=>({done:true,result})),
          new Promise(resolve=>setTimeout(()=>resolve({done:false}),50))
        ]);
        if(!settled.done){
          report.repairProgress={...(report.repairProgress||{}),phase:'copying',
            elapsedMs:Math.round(performance.now()-repairStartedAt),heartbeats:proof?.heartbeats||0};
          if(!report.lastRepairLog||performance.now()-(report.lastRepairLogAt||0)>2000){
            report.lastRepairLogAt=performance.now();logRepair({waiting:true});
          }
          display();
          continue;
        }
        report.replicasAfterRepair=settled.result.ready;
        if(report.stage==='failed')break;
        if(report.replicasAfterRepair!==3)throw Error('ISO replica rebuild failed');
        repairCompleted=true;
        report.stage='qemu-running';
        logRepair({repairComplete:true});
        if(linuxMode){
          // Yield once more so the guest can emit heartbeats after the copy storm.
          await new Promise(r=>setTimeout(r,0));
          // Sample after repair returns; require new heartbeats beyond that sample.
          report.heartbeatAtRepairCompletion=linuxProof(readGuest()).heartbeats;
          display();
          continue;
        }
      }
      if(!linuxMode||requireRepairHeartbeat(proof,report.heartbeatAtRepairCompletion)){
        if(linuxMode)report.heartbeatAfterRepair=proof.heartbeats;
        if(distributedMode&&interactiveMode){
          const fabricLog=(()=>{try{return mod.FS.readFile('/genesis-fabric.log',{encoding:'utf8'});}catch{return '';}})();
          const channel=await import('/genesis-ram/qemu-mailbox.mjs');
          report.liveDiag=channel.readFabricCounters();
          if(!fabricLog.includes('GENESIS_FABRIC ram-ready')||!fabricLog.includes('GENESIS_FABRIC cpu-ready')||
             !channel.fabricCommand||!channel.fabricCtrl||
             !(report.ramFills>0)||!(report.cpuEpoch>0)||!(report.cpuGrants>0)||
             !(report.liveDiag&&report.liveDiag.providerTb0>0))
            {display();await new Promise(r=>setTimeout(r,200));continue;}
          channel.bindFabricCommand(channel.fabricCommand);
          channel.bindFabricCtrl(channel.fabricCtrl);
          report.booted=true;report.stage='running';report.guestRebooted=false;display();
            const waitCommandClear=async command=>{
            const until=performance.now()+8000;
            while(performance.now()<until){
              if(channel.fabricCommandCleared())return;
              // A CPU provider can start before its command listener is ready.
              // Rebroadcast the shared command buffer until that provider consumes it.
              channel.bindFabricCommand(command);
              await new Promise(r=>setTimeout(r,50));
            }
            throw Error('Genesis fabric command was not consumed');
          };
          window.genesisHardware={
            async dropRamCache(){
              if(!channel.fabricCommand)throw Error('Genesis fabric command channel missing');
              channel.bindFabricCommand(channel.fabricCommand);
              channel.storeFabricCommand(0,1);
              await waitCommandClear(channel.fabricCommand);
              await new Promise(r=>setTimeout(r,1500));
              channel.storeFabricCommand(0,2);
              await waitCommandClear(channel.fabricCommand);
              report.ramCacheDropped=true;display();
            },
            async disconnectRam(){
              report.ramLost=await ramFabric.memory.lose([0,1]);
              report.ramReplicasAfterLoss=ramFabric.memory.liveCount();
              display();
            },
            async replaceRam(){
              report.ramRepairedPages=await ramFabric.memory.repair([
                ramFabric.peers[2],ramFabric.peers[3],ramFabric.peers[4],ramFabric.peers[5],ramFabric.peers[6]]);
              report.ramReplicasAfterRepair=ramFabric.memory.liveCount();
              display();
            },
            async disconnectCpu(){
              const liveChannel=await import('/genesis-ram/qemu-mailbox.mjs');
              if(!liveChannel.fabricCommand||!liveChannel.fabricCtrl)throw Error('Genesis fabric control channel missing');
              liveChannel.bindFabricCommand(liveChannel.fabricCommand);
              liveChannel.bindFabricCtrl(liveChannel.fabricCtrl);
              const loss=cpuFabric.fabric.lose('cpu-peer-0');
              report.cpuLost=loss.lost;report.cpuOwnerAfterLoss=loss.owner;report.cpuReplicasAfterLoss=loss.replicas;
              Atomics.store(liveChannel.fabricCtrl,0,1);
              liveChannel.storeFabricCommand(1,1);
              liveChannel.storeFabricCommand(0,5);
              const until=performance.now()+15000;
              while(performance.now()<until){
                const live=liveChannel.readFabricCounters();
                report.liveDiag=live;
                if(live&&live.runningOwner===1&&live.providerTb1>8)break;
                await new Promise(r=>setTimeout(r,200));
              }
              if(!report.liveDiag||report.liveDiag.runningOwner!==1||!(report.liveDiag.providerTb1>8))
                throw Error('Replacement CPU provider did not start: owner '+
                  (liveChannel.fabricCommand?Atomics.load(liveChannel.fabricCommand,1):'none')+
                  ' cmd '+(liveChannel.fabricCommand?Atomics.load(liveChannel.fabricCommand,0):'none')+
                  ' running '+(report.liveDiag&&report.liveDiag.runningOwner)+
                  ' tb1 '+(report.liveDiag&&report.liveDiag.providerTb1)+
                  ' fabric '+((()=>{try{return mod.FS.readFile('/genesis-fabric.log',{encoding:'utf8'}).slice(-240);}catch{return '';}})()));
              display();
            },
            async replaceCpu(){
              await cpuFabric.fabric.replace(cpuFabric.peers[3]);
              report.cpuReplicasAfterRepair=cpuFabric.fabric.replicas();
              display();
            },
            async disconnectStorage(){
              if(socketMode)throw Error('Interactive storage disconnect uses in-process providers');
              nodes[0].up=false;nodes[1].up=false;
              report.replicasAfterLoss=nodes.filter(node=>node.up).length;
              display();
            },
            async repairStorage(){
              if(socketMode)throw Error('Interactive storage repair uses in-process providers');
              nodes[0].up=true;nodes[1].up=true;
              report.replicasAfterRepair=(await repairBoot(nodes,hash)).ready;
              display();
            }
          };
          while(report.stage==='running'){
            const liveProof=linuxProof(readGuest());
            report.heartbeatCount=liveProof.heartbeats;
            report.liveDiag=channel.readFabricCounters();
            report.serialTail=readGuest().slice(-4096);
            try{report.fabricLog=(mod.FS.readFile('/genesis-fabric.log',{encoding:'utf8'})||'').slice(-800);}catch{}
            if(channel.fabricCommand)channel.bindFabricCommand(channel.fabricCommand);
            if(channel.fabricCtrl)channel.bindFabricCtrl(channel.fabricCtrl);
            display();
            await new Promise(r=>setTimeout(r,500));
          }
          break;
        }
        if(distributedMode){
          const fabricLog=(()=>{try{return mod.FS.readFile('/genesis-fabric.log',{encoding:'utf8'});}catch{return '';}})();
          report.fabricLog=fabricLog.slice(-4096);
          {const channel=await import('/genesis-ram/qemu-mailbox.mjs');report.liveDiag=channel.readFabricCounters();if(report.liveDiag){report.execProvider=report.liveDiag.execProvider;report.providerTb=[report.liveDiag.providerTb0,report.liveDiag.providerTb1,report.liveDiag.providerTb2,report.liveDiag.providerTb3];}}
          if(!fabricLog.includes('GENESIS_FABRIC ram-ready')||!fabricLog.includes('GENESIS_FABRIC cpu-ready')||
             !fabricLog.includes('GENESIS_FABRIC cpu-provider-ready')||
             !(report.ramFills>0)||!(report.cpuEpoch>0)||!(report.cpuGrants>0)||
             !(report.liveDiag&&report.liveDiag.providerTb0>0))
            {display();await new Promise(r=>setTimeout(r,200));continue;}
          if(!report.soakStarted){
            report.soakStarted=performance.now();
            report.heartbeatAtSoak=proof.heartbeats;
            report.stage='linux-soak';display();
          }
          if(performance.now()-report.soakStarted<(params.get('soakMs')?Number(params.get('soakMs')):120000) || proof.heartbeats<report.heartbeatAtSoak+10){
            display();
            console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'linux-soak',elapsedMs:Math.round(performance.now()-report.soakStarted),heartbeats:proof.heartbeats,cpuEpoch:report.cpuEpoch||0}));
            await new Promise(r=>setTimeout(r,500));
            continue;
          }
          report.soakMs=Math.round(performance.now()-report.soakStarted);
          if(!report.ramCacheDropped){
            report.stage='ram-cache-drop';display();
            const channel=await import('/genesis-ram/qemu-mailbox.mjs');
            if(!channel.fabricCommand)throw Error('Genesis fabric command channel missing');
            report.fabricDiag={...channel.fabricDiag};
            channel.storeFabricCommand(0,1);
            await new Promise(r=>setTimeout(r,1500));
            const fillsBeforeDrop=report.ramProviderFills||0;
            const beatsBeforeDrop=proof.heartbeats;
            channel.storeFabricCommand(0,2);
            report.ramCacheDropped=true;
            report.providerFillsBeforeDrop=fillsBeforeDrop;
            report.heartbeatBeforeRamDrop=beatsBeforeDrop;
            report.recoveryMode='cache-drop-refill';
            display();
            continue;
          }
          if((report.ramProviderFills||0)<=(report.providerFillsBeforeDrop||0))
            {const channel=await import('/genesis-ram/qemu-mailbox.mjs');report.fabricDiag={...channel.fabricDiag};display();console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'ram-refill',stage:report.stage,heartbeats:proof.heartbeats,providerFills:report.ramProviderFills||0,commits:report.ramCommits||0,cpuEpoch:report.cpuEpoch||0,ramFills:report.ramFills||0,fabric:report.fabricDiag,cmd:channel.fabricCommand?Atomics.load(channel.fabricCommand,0):null,serial:(report.serialTail||'').slice(-160)}));await new Promise(r=>setTimeout(r,200));continue;}
          if(proof.heartbeats<report.heartbeatBeforeRamDrop+2)
            {display();console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'post-drop-heartbeat',heartbeats:proof.heartbeats,need:report.heartbeatBeforeRamDrop+2,providerFills:report.ramProviderFills||0,cpuEpoch:report.cpuEpoch||0}));await new Promise(r=>setTimeout(r,200));continue;}
          report.heartbeatAfterRamDrop=proof.heartbeats;
          report.providerFillsAfterDrop=report.ramProviderFills;
          if(!report.ramLost){
            report.stage='ram-provider-loss';display();
            report.ramLost=await ramFabric.memory.lose([0,1]);
            report.ramReplicasAfterLoss=ramFabric.memory.liveCount();
            if(report.ramReplicasAfterLoss!==3)throw Error('Expected three surviving RAM providers');
            report.heartbeatAtRamLoss=proof.heartbeats;
            display();
            continue;
          }
          if(proof.heartbeats<report.heartbeatAtRamLoss+2)
            {display();await new Promise(r=>setTimeout(r,200));continue;}
          if(!report.ramRepaired){
            report.ramRepairedPages=await ramFabric.memory.repair([
              ramFabric.peers[2],ramFabric.peers[3],ramFabric.peers[4],ramFabric.peers[5],ramFabric.peers[6]]);
            report.ramRepaired=true;
            report.ramReplicasAfterRepair=ramFabric.memory.liveCount();
            if(report.ramReplicasAfterRepair!==5)throw Error('RAM redundancy was not restored');
            report.heartbeatAtRamRepair=proof.heartbeats;
            display();
            continue;
          }
          if(proof.heartbeats<report.heartbeatAtRamRepair+2)
            {display();await new Promise(r=>setTimeout(r,200));continue;}
          if(!report.cpuLost){
            const channel=await import('/genesis-ram/qemu-mailbox.mjs');
            if(!channel.fabricCommand||!channel.fabricCtrl)throw Error('Genesis fabric control channel missing');
            const loss=cpuFabric.fabric.lose('cpu-peer-0');
            report.cpuLost=loss.lost;report.cpuOwnerAfterLoss=loss.owner;report.cpuReplicasAfterLoss=loss.replicas;
            report.cpuGrantsAtLoss=report.cpuGrants||0;
            report.heartbeatAtCpuLoss=proof.heartbeats;
            report.recoveryMode='cpu-owner-transfer';
            report.cpuRestoreSkipped=true;
            Atomics.store(channel.fabricCtrl,0,1);
            channel.storeFabricCommand(1,1);
            channel.storeFabricCommand(0,5);
            display();
            continue;
          }
          {const channel=await import('/genesis-ram/qemu-mailbox.mjs');const live=channel.readFabricCounters();report.liveDiag=live;
            if(report.providerTbAtLoss==null&&live&&live.runningOwner===1)report.providerTbAtLoss=live.providerTb0;
            const replacementTb=live?live.providerTb1:0;
            if((report.cpuGrants||0)<=(report.cpuGrantsAtLoss||0)||proof.heartbeats<report.heartbeatAtCpuLoss+2||
               !live||live.runningOwner!==1||!(replacementTb>8)||live.providerTb0!==report.providerTbAtLoss)
              {display();console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'cpu-provider-exec',grants:report.cpuGrants||0,live,heartbeats:proof.heartbeats}));await new Promise(r=>setTimeout(r,200));continue;}
            report.providerTbAfterLoss=replacementTb;}
          if(report.cpuReplicasAfterRepair!==3){
            await cpuFabric.fabric.replace(cpuFabric.peers[3]);
            report.cpuReplicasAfterRepair=cpuFabric.fabric.replicas();
            if(report.cpuReplicasAfterRepair!==3)throw Error('CPU redundancy was not restored');
          }
          // After the replacement CPU is executing, write dirty cache pages
          // back to the providers, drop the local cache, and require the same
          // Linux heartbeat to resume from provider fills. No QEMU rebuild.
          if(!report.postCpuRamDrop){
            const channel=await import('/genesis-ram/qemu-mailbox.mjs');
            if(!channel.fabricCommand)throw Error('Genesis fabric command channel missing');
            channel.bindFabricCommand(channel.fabricCommand);
            if(channel.fabricCtrl)channel.bindFabricCtrl(channel.fabricCtrl);
            const live=channel.readFabricCounters();
            report.dirtyBeforePostCpuWriteback=live?.dirty??null;
            report.commitsBeforePostCpuWriteback=report.ramCommits||0;
            channel.bindFabricCommand(channel.fabricCommand);
            if(channel.fabricCtrl)channel.bindFabricCtrl(channel.fabricCtrl);
            channel.storeFabricCommand(0,1);
            const writebackUntil=performance.now()+20000;
            while(performance.now()<writebackUntil&&!channel.fabricCommandCleared()){
              channel.bindFabricCommand(channel.fabricCommand);
              channel.storeFabricCommand(0,1);
              await new Promise(r=>setTimeout(r,50));
            }
            if(!channel.fabricCommandCleared())
              throw Error('Dirty RAM writeback was not consumed: 1');
            await new Promise(r=>setTimeout(r,1500));
            report.commitsAfterPostCpuWriteback=report.ramCommits||0;
            if(report.commitsAfterPostCpuWriteback<report.commitsBeforePostCpuWriteback)
              throw Error('RAM commits fell during post-failover writeback');
            report.providerFillsBeforePostCpuDrop=report.ramProviderFills||0;
            report.heartbeatBeforePostCpuDrop=proof.heartbeats;
            channel.storeFabricCommand(0,2);
            report.postCpuRamDrop=true;
            report.recoveryMode='post-cpu-cache-drop';
            display();
            continue;
          }
          if((report.ramProviderFills||0)<=(report.providerFillsBeforePostCpuDrop||0)){
            display();
            console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'post-cpu-ram-refill',heartbeats:proof.heartbeats,providerFills:report.ramProviderFills||0,need:report.providerFillsBeforePostCpuDrop,commits:report.ramCommits||0}));
            await new Promise(r=>setTimeout(r,200));
            continue;
          }
          if(proof.heartbeats<report.heartbeatBeforePostCpuDrop+2){
            display();
            console.log('GENESIS_BOOT_WAIT',JSON.stringify({why:'post-cpu-heartbeat',heartbeats:proof.heartbeats,need:report.heartbeatBeforePostCpuDrop+2}));
            await new Promise(r=>setTimeout(r,200));
            continue;
          }
          if(proof.invalid||proof.heartbeats<report.heartbeatAtCpuLoss)
            throw Error('Linux heartbeat restarted after CPU failover');
          report.providerFillsAfterPostCpuDrop=report.ramProviderFills;
          report.heartbeatAfterPostCpuDrop=proof.heartbeats;
          report.cpuRamDistributed=true;
          report.guestRebooted=false;
        }
        if(writableMode&&!report.swap.passed){
          if(!debug.includes('GENESIS_PINNED_PRESSURE_VERIFIED pages=8'))throw Error('Missing pinned memory verification');
          report.pinnedPressureVerified=true;
          await swap.verify(debug);swap.verifyCapacity(debug);
        }
        if(!writableMode||(await writableProbe.advance(debug,proof.heartbeats)&&await ramProbe(span.get(),debug,proof.heartbeats))){
          if(params.get('managed')==='1'){
            if(!debug.includes('GENESIS_TUN_READY gen0=10.77.0.1 peer=10.77.0.2 udp=8081'))throw Error('No guest TUN');
            const {route}=await import('/genesis-net/link.mjs');
            network=await route(pinnedControl,window.signalNetworkPeer);
            report.network=network.stats;
          }
          report.booted=true;report.stage='passed';break;
        }
      }
    }
    display();
    if(linuxMode&&mod&&(!report.lastMirror||performance.now()-report.lastMirror>2000)){
      report.lastMirror=performance.now();
      try{report.serialMirror=mod.FS.readFile('/genesis-serial-mirror.log',{encoding:'utf8'}).slice(-80);console.log('GENESIS_SERIAL_MIRROR', report.serialMirror);}catch{}
    }
    if(distributedMode&&(!report.lastProgress||performance.now()-report.lastProgress>2000)){
      report.lastProgress=performance.now();
      {const channel=await import('/genesis-ram/qemu-mailbox.mjs');report.liveDiag=channel.readFabricCounters();report.fabricCtrlReady=!!channel.fabricCtrl;report.fabricCmdReady=!!channel.fabricCommand;}
      try{report.fabricLog=(mod.FS.readFile('/genesis-fabric.log',{encoding:'utf8'})||'').slice(-500);}catch{}
      try{report.abortLog=(mod.FS.readFile('/genesis-abort.log',{encoding:'utf8'})||'').slice(-400);}catch{report.abortLog='';}
      console.log('GENESIS_BOOT_PROGRESS',JSON.stringify({stage:report.stage,ready:proof?.ready||false,heartbeats:report.heartbeatCount||0,replicasAfterLoss:report.replicasAfterLoss,ramFills:report.ramFills||0,providerFills:report.ramProviderFills||0,commits:report.ramCommits||0,cpuEpoch:report.cpuEpoch||0,cpuGrants:report.cpuGrants||0,reads:report.reads,debugBytes:(()=>{try{return mod.FS.readFile('/genesis-debug.log').length;}catch{return -1;}})(),mirrorBytes:(()=>{try{return mod.FS.readFile('/genesis-serial-mirror.log').length;}catch{return -1;}})(),mirrorTail:(()=>{try{return mod.FS.readFile('/genesis-serial-mirror.log',{encoding:'utf8'}).slice(-40);}catch{return '';}})(),ctrl:report.fabricCtrlReady,cmd:report.fabricCmdReady,diag:report.liveDiag,abortLog:report.abortLog||'',fabric:(report.fabricLog||'').slice(-240),serial:(report.serialTail||'').slice(-180)}));
    }
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  diagnostics();
  if(report.stage!=='passed')throw Error('QEMU guest proof or replica repair did not complete');
  display();
  // Managed instances retain all I/O bridges until the owner is stopped.
  // Continue checking the guest's serial stream even with zero viewers.
  if(params.get('managed')==='1'&&linuxMode){
    const ready=readGuest().match(/^GENESIS_HTTP_READY port=8080 pid=(\d+)\r?$/m);
    if(!ready||Number(ready[1])<=1||!pinnedControl)throw Error('Guest HTTP gateway unavailable');
    window.fetchGuestHealth=guestHTTP(pinnedControl,Number(ready[1]),report.guestKernel);
    if(params.get('pair')==='1')window.guestPair=pair(pinnedControl);
    report.bootId=crypto.randomUUID();
    let last=report.heartbeatCount,changed=performance.now();
    while(report.stage==='passed'){
      await new Promise(resolve=>setTimeout(resolve,500));
      const proof=linuxProof(readGuest());
      if(!proof.ready||proof.heartbeats<last||report.moduleExitCode!==undefined||report.mailboxFailures)
        throw Error('Managed guest exited or lost its heartbeat sequence');
      if(proof.heartbeats>last){last=proof.heartbeats;changed=performance.now();}
      if(performance.now()-changed>60000){
        let serialBytes=-1,cpuBytes=-1;
        try{serialBytes=mod.FS.readFile('/genesis-debug.log').length;}catch{}
        try{cpuBytes=mod.FS.readFile('/genesis-local-cpu.log').length;}catch{}
        throw Error('Managed guest heartbeat stalled at '+last+' serialBytes='+serialBytes+' cpuBytes='+cpuBytes);
      }
    }
  }
} catch(e){diagnostics();fail(redact(e?.stack||e));}
finally{network?.close();swapPool?.close();rtcPool?.close();swapDevice?.close();writableProbe?.close();restoreDiskBridge?.();session?.close();restoreWorkerBridge?.();restoreRamBridge?.();restoreCpuBridge?.();ramMailbox?.close();cpuMailbox?.close();span?.close();}
