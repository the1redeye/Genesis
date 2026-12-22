const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {createSocketHarness}=require('./socket-harness.cjs');
const {report:pairHost}=require('../cloud/pair-diag.cjs');
const socketMode=process.argv.includes('--socket-peers'),localMode=process.argv.includes('--local-control');
const writeLoss=process.argv.includes('--loss-on-write');
const writableMode=process.argv.includes('--writable-disk');
const browserRamMode=process.argv.includes('--browser-ram');
const distributedMode=process.argv.includes('--distributed')||browserRamMode;
const linuxMode=process.argv.includes('--linux-iso')||writableMode||distributedMode;
assert.ok(!writableMode||socketMode,'Writable acceptance needs socket peers');
assert.ok(!(localMode&&socketMode),'Choose one acceptance mode');
let harness,durableHarness,voters,ramPeers,swapHarness,rtcHarness;
const root=path.resolve(__dirname,'..'), output=path.join(root,'build-output');
const mappings={'/genesis-net/':path.join(root,'../genesis-net'),'/genesis-rtc/':path.join(root,'../genesis-rtc'),'/genesis-ram/':path.join(root,'../genesis-ram'),'/genesis-cpu/':path.join(root,'../genesis-cpu'),'/genesis-control/':path.join(root,'../genesis-control'),'/genesis-storage/':path.join(root,'../genesis-storage'),'/devices/':path.join(root,'devices'),'/smoke/':path.join(root,'smoke'),'/qemu/':path.join(output,'qemu-web'),'/fixtures/':path.join(output,'smoke'),'/fixtures-writable/':path.join(output,'writable'),'/storage/':path.join(root,'../genesis-storage')};
const vendorFiles={'/vendor/xterm.js':require.resolve('xterm'),'/vendor/xterm-pty.js':require.resolve('xterm-pty'),'/vendor/xterm.css':path.join(root,'node_modules/xterm/css/xterm.css')};
const types={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.wasm':'application/wasm','.iso':'application/octet-stream','.json':'application/json','.css':'text/css; charset=utf-8'};
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  try{
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(pathname==='/test-peer-config'&&socketMode&&harness&&req.method==='GET'){
      res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');return res.end(JSON.stringify(harness.config()));
    }
    if(pathname==='/test-peer-failure'&&socketMode&&harness&&req.method==='POST'){
      // This HTTP service binds to loopback and is only for this acceptance test.
      if(!harness.authorizeControl(req.headers['x-genesis-test-control'])){res.writeHead(403);return res.end('Forbidden');}
      const result=await harness.failTwo();res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(result));
    }
    if(pathname==='/test-durable-config'&&writableMode&&durableHarness&&req.method==='GET'){
      res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');return res.end(JSON.stringify({...durableHarness.config(),...voters.config()}));
    }
    if(pathname==='/test-durable-failure'&&writableMode&&durableHarness&&req.method==='POST'){
      if(!durableHarness.authorize(req.headers['x-genesis-test-control'])){res.writeHead(403);return res.end('Forbidden');}
      const [result,lostVoters]=await Promise.all([durableHarness.failTwo(),voters.failTwo()]);result.lostVoters=lostVoters;res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(result));
    }
    if(Object.hasOwn(vendorFiles,pathname)){
      const file=vendorFiles[pathname];
      if(!fs.statSync(file).isFile())throw Error('missing pinned vendor file');
      res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
      res.setHeader('Content-Length',fs.statSync(file).size);
      fs.createReadStream(file).pipe(res);return;
    }
    const prefix=Object.keys(mappings).find(p=>pathname.startsWith(p));
    if(!prefix)throw Error('not found');
    const base=mappings[prefix], file=path.resolve(base,pathname.slice(prefix.length));
    if(!file.startsWith(base+path.sep)||!fs.statSync(file).isFile())throw Error('not found');
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');
    res.setHeader('Content-Length',fs.statSync(file).size);
    fs.createReadStream(file).pipe(res);
  }catch{res.writeHead(404);res.end('not found');}
});
(async()=>{
 let browser,page,netPeer,browserRamTracker=null;
 const logs=[];
 const managed=process.argv.includes('--managed');
 const paired=managed&&process.argv.includes('--pair');
 const prefix=paired?'pair-'+process.pid+'-':'';
 let stopping=false;
 function stop(){
   stopping=true;
   if(page&&!page.isClosed())page.close().catch(()=>{});
 }
 if(managed){
   assert.ok(process.send&&linuxMode&&socketMode);
   process.on('message',m=>{if(m==='stop')stop();});
   process.once('disconnect',stop);
 }
 const reportName=prefix+(browserRamMode?'browser-ram-':'')+(writeLoss?'write-loss-':'')+(writableMode?'writable-linux-':linuxMode?'linux-':'')+(localMode?'actual-qemu-boot-local-control.json':socketMode?'actual-qemu-boot-socket.json':'actual-qemu-boot.json');
 const logName=prefix+(browserRamMode?'browser-ram-':'')+(writeLoss?'write-loss-':'')+(writableMode?'writable-linux-':linuxMode?'linux-':'')+(localMode?'browser-local-control.log':socketMode?'browser-socket.log':'browser.log');
 try{
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
   if(socketMode)harness=await createSocketHarness('http://127.0.0.1:'+server.address().port);
   if(writableMode){
     const {createDurableHarness}=await import('../../genesis-storage/qemu/provider-harness.mjs');
     const {startRamPeers}=await import('../../genesis-ram/harness.mjs');
     if(!writeLoss)ramPeers=await startRamPeers('http://127.0.0.1:'+server.address().port);
     const {createVoters}=await import('../../genesis-control/voter-harness.mjs');
     voters=await createVoters('http://127.0.0.1:'+server.address().port);
     durableHarness=await createDurableHarness('http://127.0.0.1:'+server.address().port);
   }
   // A second guest browser must not freeze the already running guest.
   // Headless Chromium can still throttle background wakeups and workers after
   // the basic background-timer flags, and the managed server then misses the
   // heartbeat window while the client is still booting.
   browser=await chromium.launch({headless:true,args:[
     '--disable-background-timer-throttling',
     '--disable-renderer-backgrounding',
     '--disable-backgrounding-occluded-windows',
     '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
     '--disable-hang-monitor',
     // Paired guests share a two-core pin. Extra renderer threads compete with
     // the four QEMU workers and can freeze boot or stall the live heartbeat.
     ...(paired?['--renderer-process-limit=2','--num-raster-threads=1']:[] )
   ]});
   const browserRamPages=[];
   if(browserRamMode){
     const {serveTracker}=await import('../devices/tracker.mjs');
     browserRamTracker=await serveTracker();
     for(let i=0;i<7;i++){
       const provider=await browser.newPage();
       browserRamPages.push(provider);
       const region=i<4?'west':'east';
       await provider.goto('http://127.0.0.1:'+server.address().port+'/devices/provider.html?tracker='+encodeURIComponent(browserRamTracker.wsUrl)+'&machine=browser-ram-'+i+'&region='+region+'&cpu=0');
       await provider.waitForFunction(()=>window.genesisProvider||window.genesisPeerError,null,{timeout:15000});
       const providerError=await provider.evaluate(()=>window.genesisPeerError||null);
       if(providerError)throw Error(providerError);
     }
   }
   page=await browser.newPage();
   if(managed){
     netPeer=await browser.newPage();
     await netPeer.goto('http://127.0.0.1:'+server.address().port+'/genesis-rtc/peer.html');
     await page.exposeFunction('signalNetworkPeer',offer=>netPeer.evaluate(async offer=>{
       const {responder}=await import('/genesis-net/link.mjs');
       window.netSession=await responder(offer);
       return window.netSession.description;
     },offer));
   }
   if(writableMode){
     const {installPool}=await import('../../genesis-rtc/harness.mjs');
     swapHarness=await installPool(browser,page,'http://127.0.0.1:'+server.address().port,'swapRtc',writeLoss?12288:0);
     if(writeLoss){
       rtcHarness=await installPool(browser,page,'http://127.0.0.1:'+server.address().port);
     }else{
       await page.exposeFunction('ramEndpoints',()=>ramPeers.configs);
       await page.exposeFunction('loseRamPeers',indices=>ramPeers.kill(indices));
     }
   }
   page.on('console',m=>{const line=m.type()+': '+m.text();logs.push(line);if(distributedMode)console.log(line);});
   page.on('pageerror',error=>logs.push('PAGE ERROR: '+error.stack));
   page.on('response',r=>{if(r.status()>=400)logs.push('HTTP '+r.status()+' '+r.url());});
   page.on('requestfailed',r=>logs.push('REQUEST FAILED: '+r.url()+' '+r.failure()?.errorText));
   const query=new URLSearchParams({loss:writeLoss?'write':'read',providers:localMode?'local-control':socketMode?'socket':'in-process',guest:writableMode?'linux-disk':linuxMode?'linux':'bios'});
   if(distributedMode)query.set('fabric','cpu-ram');
   if(browserRamMode){query.set('browserRam','1');query.set('tracker',browserRamTracker.wsUrl);}
   if(process.env.GENESIS_SOAK_MS)query.set('soakMs', process.env.GENESIS_SOAK_MS);
   if(stopping)return;
   if(paired)query.set('pair','1');
   let hardware;
   if(managed){
     const {shape}=await import('./hardware.mjs');
     hardware=shape(process.env.GENESIS_HARDWARE);
     query.set('managed','1');
     query.set('hardware',JSON.stringify(hardware));
   }
   await page.goto('http://127.0.0.1:'+server.address().port+'/smoke/index.html?'+query,{waitUntil:'domcontentloaded'});
   const bootTimeout=writableMode?2520000:distributedMode?1260000:linuxMode?900000:210000;
   const bootStarted=Date.now();
   // Keep the booting guest page scheduled the same way the managed heartbeat
   // loop does after pass. Do not rotate bringToFront across RTC peers; that
   // adds noise without preventing a QEMU-wasm freeze under dual-guest load.
   let lastCpuBytes=-1,cpuChanged=Date.now(),hostSampled=0;
   while(Date.now()-bootStarted<bootTimeout){
     await page.bringToFront();
     const live=await page.evaluate(()=>window.genesisBootReport||null);
     if((distributedMode||managed)&&live)console.log('GENESIS_LIVE_REPORT',JSON.stringify({stage:live.stage,heartbeats:live.heartbeatCount||0,cpuEpoch:live.cpuEpoch||0,cpuGrants:live.cpuGrants||0,ramFills:live.ramFills||0,providerFills:live.ramProviderFills||0,commits:live.ramCommits||0,capacityWritten:live.capacity?.writtenSlots||0,capacityPuts:live.capacity?.puts||0,capacityGets:live.capacity?.gets||0,capacityPending:live.capacity?.pendingSlots??null,swapOutstanding:(live.swap?.rtc||[]).reduce((n,p)=>n+(p.outstanding||0),0),localCpuBytes:live.localCpuBytes??-1,fabric:live.fabricDiag||null,ramMailboxFailures:live.ramMailboxFailures||0,cpuMailboxFailures:live.cpuMailboxFailures||0,lastRamError:live.lastRamError||null,lastCpuError:live.lastCpuError||null,serial:(live.serialTail||'').slice(-120)}));
     if(managed&&live){
       const cpuBytes=live.localCpuBytes??-1;
       if(cpuBytes!==lastCpuBytes){lastCpuBytes=cpuBytes;cpuChanged=Date.now();}
       const frozen=cpuBytes>=0&&live.stage==='qemu-running'&&Date.now()-cpuChanged>15000;
       if(Date.now()-hostSampled>=5000){
         pairHost(frozen?'guest-cpu-frozen':'guest-boot',process.pid,{full:frozen,frozen,guest:{stage:live.stage,heartbeats:live.heartbeatCount||0,localCpuBytes:cpuBytes,capacityWritten:live.capacity?.writtenSlots||0,serial:(live.serialTail||'').slice(-80)}});
         hostSampled=Date.now();
       }
     }
     if(live&&['passed','failed'].includes(live.stage))break;
     await new Promise(r=>setTimeout(r,managed||writableMode?500:5000));
   }
   await page.waitForFunction(()=>['passed','failed'].includes(window.genesisBootReport?.stage),null,{timeout:5000});
   const report=await page.evaluate(()=>window.genesisBootReport);
   fs.writeFileSync(path.join(output,reportName),JSON.stringify(report,null,2));
   assert.equal(report.stage,'passed',JSON.stringify(report));
   if(managed)assert.deepEqual(report.hardware,hardware);
   assert.equal(report.booted,true);assert.equal(report.ptyReady,true);assert.equal(report.moduleReady,true);assert.equal(report.guestVcpus,1);assert.equal(report.tcgThreadMode,'multi');assert.equal(report.guestBootObserved,true);
   assert.equal(report.linuxBooted,linuxMode);
   if(linuxMode){
     assert.equal(report.fixtureNativeControl,true);
     assert.match(report.guestProof,/^GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=\S+$/);
     assert.equal(report.guestKernel,report.expectedKernel);
     assert.ok(report.heartbeatCount>=3);
   }else assert.ok(report.guestProof.includes('GENESIS_V146_BOOTED\n'));
   if(localMode){
     assert.equal(report.providerMode,'local-control');assert.equal(report.reads,0);assert.equal(report.replicasBefore,0);
     console.log(linuxMode?'PATCHED_QEMU_LINUX_CD_CONTROL_PASSED':'PATCHED_QEMU_LOCAL_ISO_CONTROL_PASSED');
   }else{
     assert.ok(report.readsAfterLoss>=1);assert.ok(report.readBytesAfterLoss>0);assert.ok(report.mailboxRequests>=2);
     assert.equal(report.mailboxFailures,0);assert.equal(report.reads,report.mailboxRequests);
     assert.deepEqual(report.readProvidersAfterLoss,['provider-2']);
     assert.equal(report.replicasBefore,3);assert.equal(report.replicasAfterLoss,1);assert.equal(report.replicasAfterRepair,3);
     if(linuxMode){
       assert.ok(report.heartbeatBeforeRepair>=3);
       assert.ok(report.heartbeatAtRepairCompletion>=report.heartbeatBeforeRepair);
       assert.ok(report.heartbeatAfterRepair>=report.heartbeatAtRepairCompletion+2);
     }
     if(socketMode){assert.equal(report.providerMode,'socket-processes');assert.equal(new Set(report.terminatedProviderPids).size,2);assert.ok(report.readProvidersAfterLoss.includes('provider-2'));}
   }
   if(writableMode){
     const cap=report.capacity;
     assert.ok(cap.passed&&cap.verifiedMiB>cap.assignedMiB&&cap.majorFaults>0);
     assert.ok(cap.readSlots>=4096&&cap.writtenSlots>=4096);
     assert.equal(cap.trigger,writeLoss?'inflight':'read');
     if(writeLoss){
       assert.ok(cap.slotsAtLoss>=12288&&cap.writesAfterLoss>0&&cap.readsAfterLoss>0);
       assert.ok(cap.writtenSlots>cap.slotsAtLoss);
     }
     assert.ok(cap.slotsAtLoss>=4096&&cap.degradedReads>=128&&cap.repairedDuringIO>0);
     assert.ok(cap.redundancyRestored&&cap.verifiedWithSpares===cap.repaired);
     assert.equal(cap.repaired+cap.replacedByWrite,cap.slotsAtLoss);
     assert.equal(new Set([...cap.lost,...cap.spares,...report.swap.lost]).size,6);
     assert.equal(report.swap.finalRepairedSlots,9);
     const sessions=report.swap.rtc;
     await swapHarness.verify(sessions);
     if(writeLoss){
       const proof=cap.recoveredWrite;
       assert.equal(proof.originalAcks,3);assert.equal(proof.replacementAcks,2);
       assert.equal(proof.verifiedPages,proof.count);
       assert.ok(swapHarness.interrupted.every(x=>x.previous===cap.slotsAtLoss&&x.count===proof.count));
       console.log('GENESIS_LINUX_INFLIGHT_WRITE_PASSED',JSON.stringify({proof,interrupted:swapHarness.interrupted}));
     }
     assert.deepEqual([...report.swap.lost,...cap.lost],sessions.slice(0,4).map(s=>s.id));
     assert.deepEqual(cap.spares,sessions.slice(7).map(s=>s.id));
     for(const s of sessions.slice(2,7))assert.ok(s.slotWrites>=cap.slotsAtLoss);
     for(const s of sessions.slice(7))assert.ok(s.slotReads>=cap.repaired&&s.slotWrites>=cap.repaired);
     console.log('GENESIS_RTC_SWAP_PASSED',JSON.stringify(sessions));
     console.log('GENESIS_PRESSURE_FAILOVER_PASSED',JSON.stringify(cap));
     console.log('GENESIS_LINUX_MEMORY_CAPACITY_PASSED',JSON.stringify(cap));
     const swap=report.swap;
     assert.ok(swap.passed&&swap.majorFaults>0);
     assert.equal(swap.restoredPages,8);assert.equal(swap.repairedSlots,9);
     assert.equal(new Set([...swap.lost,...report.ram.losses.flat()]).size,6);
     console.log('GENESIS_LINUX_ANONYMOUS_SWAP_PASSED',JSON.stringify(swap));
     const ram=report.ram;
     assert.equal(ram.passed,true);assert.equal(ram.repaired,8);
     assert.deepEqual(ram.guestChecks,[1,2]);assert.equal(new Set(ram.losses.flat()).size,4);
     assert.ok(ram.endHeartbeat>=ram.startHeartbeat+2);
     if(writeLoss){
       await rtcHarness.verify(ram.rtc);
       assert.deepEqual(ram.losses.flat(),ram.rtc.slice(0,4).map(s=>s.id));
       console.log('GENESIS_LINUX_RTC_PAGES_PASSED',JSON.stringify(ram.rtc));
     }
     console.log('GENESIS_LINUX_RAM_RECOVERY_PASSED',JSON.stringify(ram));
     const w=report.writable;
     assert.equal(w.stage,'passed');assert.equal(w.firstWriteBytes,4096);assert.equal(w.firstReadBytesAfterLoss,4096);assert.equal(w.secondWriteBytes,4096);
     assert.equal(w.replicasBefore,3);assert.equal(w.replicasAfterLoss,1);assert.equal(w.replicasAfterRepair,3);
     assert.equal(new Set(w.terminatedProviderPids).size,2);
     assert.ok(w.directReadSeqAfterLoss>=w.directReadSeqAtLoss+2);
     assert.ok(w.finalReceipt.generation>w.gateReceipt.generation);
     assert.ok(w.finalGuestHeartbeat>=w.guestHeartbeatAtRepair+2);
     assert.ok(w.guestFlushes>=2);
     assert.equal(new Set(w.lostVoters).size,2);
     assert.equal(w.recoveredGeneration,w.beforeLossReceipt.generation);
     assert.equal(w.publications.at(-1).generation,w.finalReceipt.generation);
     assert.equal(w.publications.at(-1).voters.length,3);
     console.log('GENESIS_QEMU_LINUX_QUORUM_PASSED');
     console.log('GENESIS_QEMU_LINUX_WRITABLE_DISK_PASSED');
   }
   if(distributedMode){
     assert.equal(report.cpuRamDistributed,true);
     assert.equal(report.ramBackend,'genesis-provider-cache');
     assert.equal(report.cpuBackend,'provider-executed-tcg');
     assert.equal(report.physicalNetworkPeers,false);
     if(browserRamMode){
       assert.equal(report.peerKind,'browser-webrtc-providers');
       assert.equal(report.browserRamPlacement.master,null);
       assert.ok(report.browserRamPlacement.ramRegions.includes('west')&&report.browserRamPlacement.ramRegions.includes('east'));
     }
     assert.equal(report.guestSwapIsPhysicalRam,false);
     assert.ok(report.soakMs>=120000);
     assert.equal(report.ramCacheDropped,true);
     assert.ok(report.providerFillsAfterDrop>report.providerFillsBeforeDrop);
     assert.equal(report.ramReplicasAfterLoss,3);
     assert.equal(report.ramReplicasAfterRepair,5);
     assert.equal(report.cpuReplicasAfterLoss,2);
     assert.equal(report.cpuReplicasAfterRepair,3);
     assert.equal(report.cpuRestoreSkipped,true);
     assert.ok((report.cpuGrants||0)>(report.cpuGrantsAtLoss||0));
     assert.equal(report.cpuOwnerAfterLoss,'cpu-peer-1');
     assert.equal(report.liveDiag.runningOwner,1);
     assert.ok(report.liveDiag.providerTb1>0);
     assert.equal(report.liveDiag.providerTb0,report.providerTbAtLoss);
     assert.ok(report.providerTbAfterLoss>8);
     assert.equal(report.liveDiag.circular,0);
     assert.ok(report.heartbeatAfterRamDrop>=report.heartbeatBeforeRamDrop+2);
     assert.equal(report.postCpuRamDrop,true);
     assert.ok(report.commitsAfterPostCpuWriteback>=report.commitsBeforePostCpuWriteback);
     assert.ok(report.providerFillsAfterPostCpuDrop>report.providerFillsBeforePostCpuDrop);
     assert.ok(report.heartbeatAfterPostCpuDrop>=report.heartbeatBeforePostCpuDrop+2);
     assert.ok(report.heartbeatAfterPostCpuDrop>=report.heartbeatAtCpuLoss);
     assert.equal(report.guestRebooted,false);
     console.log('GENESIS_QEMU_LINUX_POST_CPU_RAM_RECOVERY_PASSED',JSON.stringify({
       commitsBefore:report.commitsBeforePostCpuWriteback,commitsAfter:report.commitsAfterPostCpuWriteback,
       fillsBefore:report.providerFillsBeforePostCpuDrop,fillsAfter:report.providerFillsAfterPostCpuDrop,
       heartbeatBefore:report.heartbeatBeforePostCpuDrop,heartbeatAfter:report.heartbeatAfterPostCpuDrop,
       guestRebooted:report.guestRebooted
     }));
     console.log('GENESIS_QEMU_LINUX_DISTRIBUTED_CPU_RAM_PASSED',JSON.stringify({
       ramFills:report.ramFills,ramProviderFills:report.ramProviderFills,ramCommits:report.ramCommits,
       cpuEpoch:report.cpuEpoch,cpuGrants:report.cpuGrants,cpuRestores:report.cpuRestores,
       ramBackend:report.ramBackend,cpuBackend:report.cpuBackend,peerKind:report.peerKind
     }));
   }
   if(!localMode)console.log(linuxMode?'GENESIS_QEMU_LINUX_STORAGE_BOOT_AND_REPAIR_PASSED':'GENESIS_QEMU_BIOS_STORAGE_BOOT_AND_REPAIR_PASSED');
   if(managed){
     assert.ok(report.bootId);
     const proof=await netPeer.evaluate(()=>window.netSession.probe());
     const link=await page.evaluate(()=>window.genesisBootReport.network);
     assert.equal(link.error,undefined);
     assert.equal(proof.first,2);assert.equal(proof.last,9);
     assert.equal(link.received,4096);assert.equal(link.sent,4096);
     assert.equal(link.bytesPerSecondEachWay,1024);
     console.log('GENESIS_GUEST_WEBRTC_IP_PASSED',JSON.stringify({link,proof}));
     process.on('message',async m=>{
       if(stopping||m?.type!=='network')return;
       let result=null;
       try{
         const probe=await netPeer.evaluate(()=>window.netSession.probe());
         const stats=await page.evaluate(()=>window.genesisBootReport.network);
         if(!stats.error&&stats.received===stats.sent&&stats.sent===(probe.last-1)*512)result={...stats,...probe};
       }catch(e){console.error('Guest network',e.message);}
       if(process.connected&&!stopping)process.send({type:'network',challenge:m.challenge,body:result});
     });
     process.on('message',async m=>{
       if(stopping||m?.type!=='health')return;
       let body=null;
       try{body=await page.evaluate(value=>window.fetchGuestHealth(value),m.challenge);}
       catch(e){console.error('Guest gateway',e.message);}
       if(process.connected&&!stopping)process.send({type:'http',challenge:m.challenge,body});
     });
     if(paired)process.on('message',async m=>{
       if(stopping||m?.type!=='pair'||!['setup','accept','get','inspect'].includes(m.action))return;
       try{
         const value=await page.evaluate(({action,arg})=>window.guestPair[action](arg),m);
         if(process.connected)process.send({type:'pair',key:m.key,value});
       }catch(e){if(process.connected)process.send({type:'pair',key:m.key,error:e.message});}
     });
     let last=0,hostSampled=0,beatChanged=Date.now();
     while(!stopping){
       await page.bringToFront();
       const sample=await page.evaluate(()=>{
         const r=window.genesisBootReport;
         return {hardware:r.hardware,bootId:r.bootId,stage:r.stage,heartbeat:r.heartbeatCount,kernel:r.guestKernel,
           replicas:r.replicasAfterRepair,verifiedMiB:r.capacity?.verifiedMiB??null,localCpuBytes:r.localCpuBytes??-1};
       });
       assert.equal(sample.stage,'passed');
       assert.deepEqual(sample.hardware,hardware);
       assert.equal(sample.bootId,report.bootId);
       assert.ok(sample.heartbeat>=last);
       if(sample.heartbeat>last&&process.connected)process.send(sample);
       if(sample.heartbeat>last)beatChanged=Date.now();
       last=sample.heartbeat;
       if(paired){
         const frozen=Date.now()-beatChanged>15000;
         if(Date.now()-hostSampled>=5000){
           pairHost(frozen?'guest-heartbeat-frozen':'guest-live',process.pid,{full:frozen,frozen,guestActive:true,guest:{heartbeat:sample.heartbeat,localCpuBytes:sample.localCpuBytes,bootId:sample.bootId}});
           hostSampled=Date.now();
         }
       }
       await new Promise(resolve=>setTimeout(resolve,300));
     }
   }else console.log(JSON.stringify(report,null,2));
 }catch(error){
   if(stopping)return;
   let state=null;try{state=page&&await page.evaluate(()=>window.genesisBootReport);}catch{}
   fs.writeFileSync(path.join(output,reportName),JSON.stringify({passed:false,error:String(error),state},null,2));
   if(paired)try{pairHost('guest-failure',process.pid,{full:true,frozen:true,guest:state&&{stage:state.stage,heartbeats:state.heartbeatCount,localCpuBytes:state.localCpuBytes}});}catch{}
   console.error(error);console.error('GENESIS_BROWSER_STATE',JSON.stringify(state));process.exitCode=1;
 }finally{
   if(managed&&process.connected)process.disconnect();
   fs.writeFileSync(path.join(output,logName),logs.join('\n'));
   // CI retains logs only, so expose the final state and diagnostics even on failures.
   for(const line of logs.slice(-100))console.log(line.replace(/genesis-(iso|disk):\/\/[0-9a-f]{32}\//g,'genesis-$1://[session]/'));
   await swapHarness?.close();await rtcHarness?.close();await browser?.close();await browserRamTracker?.close();await ramPeers?.close();await voters?.close();await durableHarness?.close();await harness?.close();server.close();
 }
})()
