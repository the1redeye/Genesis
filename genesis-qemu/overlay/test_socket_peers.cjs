const {fork}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {readInWorker,createMailbox}=require('./test_mailbox.cjs');
const fixture=fs.readFileSync(path.join(__dirname,'test_iso_v144.cjs'),'utf8').split('async function v144SelfTest()')[0];
const {repairBoot,isoInventory,readBoot,digest,createV144ISO}=new Function(fixture+';return {repairBoot,isoInventory,readBoot,digest,createV144ISO};')();
const token=crypto.randomBytes(32).toString('hex'),allChildren=[],checks=[];
const check=(ok,name)=>{assert.ok(ok,name);checks.push(name);console.log('PASS:',name);};
async function expectFailure(fn){try{await fn();return false;}catch{return true;}}
async function startPeer(i){
  const child=fork(path.join(__dirname,'socket-provider.cjs'),[],{env:{...process.env,GENESIS_TEST_RPC_TOKEN:token},stdio:['ignore','ignore','inherit','ipc']});
  allChildren.push(child);
  const details=await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Peer startup timeout')),4000);
    child.once('message',m=>{clearTimeout(timeout);resolve(m);});
    child.once('error',e=>{clearTimeout(timeout);reject(e);});
    child.once('exit',code=>{clearTimeout(timeout);reject(Error('Peer exited during startup: '+code));});
  });
  assert.equal(details.pid,child.pid);
  return {
    id:'tcp-provider-'+i,child,pid:details.pid,port:details.port,reads:0,rpcCalls:0,
    // Deliberately keep stale discovery entries after a crash. HTTP failures must
    // be handled rather than relying on a simulated "offline" flag.
    live(){return true;},
    async call(op,p){
      this.rpcCalls++;
      const response=await fetch('http://127.0.0.1:'+this.port+'/rpc',{
        method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Connection:'close'},
        signal:AbortSignal.timeout(1000),body:JSON.stringify({op,p})
      });
      const payload=await response.json();
      if(!response.ok)throw Error(payload.error||'HTTP '+response.status);
      assert.equal(payload.pid,this.pid,'unexpected peer identity');
      if(op==='isoRead')this.reads++;
      return payload.value;
    }
  };
}
async function stopPeer(node){
  if(node.child.exitCode!==null||node.child.signalCode!==null)return;
  await new Promise((resolve,reject)=>{
    const t=setTimeout(()=>{node.child.kill('SIGKILL');reject(Error('Peer did not terminate'));},3000);
    node.child.once('exit',()=>{clearTimeout(t);resolve();});
    node.child.kill('SIGTERM');
  });
}
async function seed(peer,bytes,hash){
  const ticket=crypto.randomUUID(),chunk=12288;
  await peer.call('isoBegin',{hash,size:bytes.length,token:ticket});
  for(let offset=0;offset<bytes.length;offset+=chunk){
    const value=await peer.call('isoChunk',{hash,token:ticket,offset,bytes:Buffer.from(bytes.subarray(offset,offset+chunk)).toString('base64')});
    assert.equal(value,Math.min(offset+chunk,bytes.length));
  }
  assert.equal(await peer.call('isoFinish',{hash,token:ticket}),bytes.length);
}
async function main(){
  const peers=await Promise.all(Array.from({length:5},(_,i)=>startPeer(i)));
  const initialPids=peers.map(p=>p.pid),initialPorts=peers.map(p=>p.port);
  check(new Set(initialPids).size===5&&new Set(initialPorts).size===5,'five independent provider processes with separate TCP listeners');
  const media=new Uint8Array(262144);for(let i=0;i<media.length;i++)media[i]=(i*17+3)&255;
  media.set([1,67,68,48,48,49,1],32768);
  const hash=await digest(media);
  check(await expectFailure(()=>seed(peers[0],media,'0'.repeat(64))),'reject a corrupt media commit over the socket transport');
  await seed(peers[0],media,hash);
  check((await repairBoot(peers,hash)).ready===3,'stream and verify three copies in separate processes');
  const api=createV144ISO({describe:async()=>{const inventory=(await isoInventory(peers,hash)).filter(p=>p.bytes);return {ready:inventory.length,size:inventory[0]?.bytes||0,sha256:hash};},read:(_id,h,o,n)=>readBoot(peers,h,o,n)});
  const iso=await api.open('network-wasm-probe'),session=createMailbox(iso);
  const read=(o,n)=>readInWorker(session.token,o,n,{timeout:3500,useWasm:true});
  const matches=(result,o,n)=>result.wasmExecuted&&result.ret===0&&Buffer.from(result.bytes).equals(Buffer.from(media.slice(o,o+n)));
  try{
    const original=await read(123,30000);
    check(matches(original,123,30000),'real WASM shared memory receives exact bytes from remote peer processes');
    await Promise.all([stopPeer(peers[0]),stopPeer(peers[1])]);
    check(await expectFailure(()=>peers[0].call('isoInfo',{hash}))&&await expectFailure(()=>peers[1].call('isoInfo',{hash})),'two actual OS provider terminations cause socket connection failures');
    const survivingReads=peers[2].reads;
    const postLoss=await read(32768,2048);
    check(matches(postLoss,32768,2048)&&peers[2].reads>survivingReads,'same live WASM-facing session reads from surviving process after both crashes');
    check((await repairBoot(peers,hash)).ready===3,'repair restores three verified media copies across surviving processes');
    const parallel=await Promise.all([read(100,4096),read(9000,8192)]);
    check(matches(parallel[0],100,4096)&&matches(parallel[1],9000,8192),'simultaneous WASM workers receive independent correct reads over sockets');
    // Crash one of the repaired copies; launch an empty replacement peer, then repair.
    await stopPeer(peers[2]);
    peers[2]=await startPeer(5);
    const empty=await peers[2].call('isoInfo',{hash});
    check(empty.bytes===0&&!initialPids.includes(peers[2].pid),'replacement process has a new identity and no cached ISO');
    check((await repairBoot(peers,hash)).ready===3&&matches(await read(0,512),0,512),'replacement joins and repairs storage without reopening the WASM-facing session');
    await Promise.all(peers.filter(p=>p.child.exitCode===null&&p.child.signalCode===null).map(stopPeer));
    const failed=await read(0,512);
    check(failed.wasmExecuted&&failed.ret===-5&&failed.unchanged,'total real provider loss fails closed without modifying shared WASM memory');
  }finally{session.close();}
  const report={passed:checks.length,checks,initialProviderProcesses:5,actualPeerCrashes:3,transport:'HTTP over real loopback TCP; one cache per OS process; real WASM import + shared memory; test coordinator stays alive',physicalDevices:1,webRTC:false,qemuCompiledIntoThisTest:false,x86GuestBooted:false,distributedCpuRamIntegrated:false};
  fs.writeFileSync(path.join(__dirname,'validation_socket_peers.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{for(const c of allChildren)if(c.exitCode===null&&c.signalCode===null)c.kill('SIGKILL');});
