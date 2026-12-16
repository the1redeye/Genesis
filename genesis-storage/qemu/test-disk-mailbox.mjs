// Exercise the exact C driver's EM_JS source with a real shared linear memory
// WASM module and one persistent worker. --browser runs the same proof in
// Chromium using direct Worker messages and independent HTTP providers.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {fork} from 'node:child_process';
import {Worker as NodeWorker} from 'node:worker_threads';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import http from 'node:http';
import * as disk from '../disk.mjs';
import {createGenesisDiskMailbox} from './disk-mailbox.mjs';

const browserMode=process.argv.includes('--browser'),pages=2;
const c=readFileSync(new URL('./genesis-disk.c',import.meta.url),'utf8');
const body=c.split('// BEGIN_GENESIS_DISK_MAILBOX_JS')[1].split('// END_GENESIS_DISK_MAILBOX_JS')[0];
function makeWasm(){
  const leb=n=>{const a=[];do{const b=n&127;n>>>=7;a.push(n?b|128:b);}while(n);return a;};
  const str=s=>{const a=[...Buffer.from(s)];return [...leb(a.length),...a];};
  const sec=(id,a)=>[id,...leb(a.length),...a];
  const type=n=>[0x60,n,...Array(n).fill(0x7f),1,0x7f];
  const fn=ops=>[...leb(ops.length+1),0,...ops];
  const out=Uint8Array.from([0,97,115,109,1,0,0,0,
    ...sec(1,[2,...type(6),...type(1)]),
    ...sec(2,[2,...str('env'),...str('io'),0,0,...str('env'),...str('memory'),2,3,pages,pages]),
    ...sec(3,[2,0,1]),
    ...sec(7,[2,...str('io'),0,1,...str('byteAt'),0,2]),
    ...sec(10,[2,...fn([0x20,0,0x20,1,0x20,2,0x20,3,0x20,4,0x20,5,0x10,0,0x0b]),...fn([0x20,0,0x2d,0,0,0x0b])])]);
  assert.ok(WebAssembly.validate(out));return out;
}
const workerCode=`
const memory=new WebAssembly.Memory({initial:${pages},maximum:${pages},shared:true});
const HEAPU8=new Uint8Array(memory.buffer);
const io=new Function('HEAPU8','token_ptr','op','offset','count','data','timeout_ms',${JSON.stringify(body)});
const wasm=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(${JSON.stringify([...makeWasm()])})),{env:{memory,io:(...args)=>io(HEAPU8,...args)}});
let seq=0;
function receive(m){
  HEAPU8.fill(165);const t=new TextEncoder().encode(m.token);HEAPU8.set(t);HEAPU8[t.length]=0;
  if(m.payload&&m.dest+m.payload.length<=HEAPU8.length)HEAPU8.set(m.payload,m.dest);
  const snapshot=HEAPU8.slice(),ret=wasm.exports.io(0,m.op,m.offset,m.count,m.dest,m.timeout);
  respond({ret,seq:++seq,shared:memory.buffer instanceof SharedArrayBuffer,isolated:globalThis.crossOriginIsolated??false,
    unchanged:HEAPU8.every((v,i)=>v===snapshot[i]),
    data:ret===0&&m.op===0?Array.from({length:m.count},(_,i)=>wasm.exports.byteAt(m.dest+i)):null});
}
`;
const assets={
  '/':['text/html','<!doctype html><meta charset="utf-8"><title>Genesis disk ABI proof</title>'],
  '/disk.mjs':['text/javascript',readFileSync(new URL('../disk.mjs',import.meta.url))],
  '/qemu/disk-mailbox.mjs':['text/javascript',readFileSync(new URL('./disk-mailbox.mjs',import.meta.url))],
  '/worker.js':['text/javascript',workerCode+'function respond(m){postMessage(m)};onmessage=e=>receive(e.data);']
};
const server=http.createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  const asset=assets[req.url];if(!asset){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',asset[0]);res.end(asset[1]);
});
let browser,page,worker,session;
const tmp=await mkdtemp(path.join(tmpdir(),'genesis-disk-abi-')),token=randomBytes(32).toString('hex'),children=[];
const checks=[],pass=label=>{checks.push(label);console.log('PASS:',label);};
async function startProviders(origin){
  return Promise.all(Array.from({length:5},async(_,i)=>{
    const dir=path.join(tmp,'peer-'+i);await mkdir(dir);
    const child=fork(fileURLToPath(new URL('../provider.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],env:{...process.env,GENESIS_DISK_DIR:dir,GENESIS_DISK_TOKEN:token,GENESIS_DISK_ALLOWED_ORIGIN:origin}});
    children.push(child);
    const m=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Provider launch timeout')),4000);
      child.once('message',m=>{clearTimeout(timer);resolve(m);});child.once('error',e=>{clearTimeout(timer);reject(e);});
      child.once('exit',code=>{clearTimeout(timer);reject(Error('Provider exited '+code));});
    });
    assert.equal(m.pid,child.pid);
    return {child,pid:child.pid,id:'peer-'+i,url:'http://127.0.0.1:'+m.port,token};
  }));
}
async function stop(child){if(child.exitCode!==null||child.signalCode!==null)return;const done=once(child,'exit');child.kill('SIGKILL');await done;}
// Runs in either platform. The browser's module serves the same disk API;
// each provider socket is direct, not a proxy through the page server.
async function setup({diskApi,createMailbox,providerInfo,makeWorker,invokeWorker}){
  let delay=false,delays=0;
  const peers=providerInfo.map(p=>{
    const base=diskApi.httpProvider(p);
    return {...base,async put(h,b){if(delay){delays++;await new Promise(r=>setTimeout(r,650));}return base.put(h,b);}};
  });
  const start=await diskApi.createDisk('abi-guest',4096*8,peers.slice(0,3));
  const session=await createMailbox({receipt:start,providers:peers.slice(0,3)});
  const worker=makeWorker();
  return {
    start,session,worker,
    async invoke(op,offset,count,options={}){
      const msg={token:session.token,op,offset,count,dest:64,timeout:30000,...options};
      return invokeWorker(worker,msg);
    },
    receipt:()=>session.receipt(),
    async replica(i){return diskApi.inspectReplica(session.receipt(),peers[i]);},
    async verify(i,offset,count){return Array.from(await diskApi.readDisk(session.receipt(),offset,count,[peers[i]]));},
    async repair(){return session.repair([peers[2],peers[3],peers[4]]);},
    async delay(on){delay=on;if(!on)await session.idle();return delays;},
    close(){session.close();worker.terminate();}
  };
}
function nodeInvoke(w,msg){
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{cleanup();reject(Error('worker did not return'));},msg.timeout+4000);
    const cleanup=()=>{clearTimeout(timeout);w.off('message',result);w.off('error',error);};
    const result=m=>{cleanup();resolve(m);},error=e=>{cleanup();reject(e);};
    w.on('message',result);w.on('error',error);w.postMessage(msg);
  });
}
try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const providers=await startProviders(origin),providerInfo=providers.map(({child,...p})=>p);
  assert.equal(new Set(providers.map(p=>p.pid)).size,5);
  let call;
  if(browserMode){
    const {chromium}=await import('playwright');
    browser=await chromium.launch({headless:true,...(process.env.GENESIS_CHROMIUM_EXECUTABLE?{executablePath:process.env.GENESIS_CHROMIUM_EXECUTABLE}:{})});
    page=await browser.newPage();await page.goto(origin);
    await page.evaluate(async({setupSource,providerInfo})=>{
      if(!crossOriginIsolated)throw Error('Browser not cross-origin isolated');
      const diskApi=await import('/disk.mjs');
      const bridge=await import('/qemu/disk-mailbox.mjs');
      window.restore=bridge.installGenesisDiskWorkerBridge();
      function invokeWorker(worker,msg){
        return new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{cleanup();reject(Error('worker timeout'));},msg.timeout+4000);
          const cleanup=()=>{clearTimeout(timer);worker.removeEventListener('message',result);worker.removeEventListener('error',error);};
          const result=e=>{cleanup();resolve(e.data);},error=e=>{cleanup();reject(Error(e.message));};
          worker.addEventListener('message',result);worker.addEventListener('error',error);worker.postMessage(msg);
        });
      }
      window.probe=await new Function('return ('+setupSource+')')()({diskApi,createMailbox:bridge.createGenesisDiskMailbox,providerInfo,makeWorker:()=>new Worker('/worker.js'),invokeWorker});
    },{setupSource:setup.toString(),providerInfo});
    call=(method,...args)=>page.evaluate(({method,args})=>window.probe[method](...args),{method,args});
  }else{
    const harness=await setup({diskApi:disk,createMailbox:createGenesisDiskMailbox,providerInfo,
      makeWorker:()=>new NodeWorker(workerCode+"const {parentPort}=require('node:worker_threads');function respond(m){parentPort.postMessage(m)};parentPort.on('message',receive);",{eval:true}),invokeWorker:nodeInvoke});
    worker=harness.worker;session=harness.session;call=(method,...args)=>harness[method](...args);
  }
  let seq=0;
  async function io(op,offset,count,opts={}){
    const r=await call('invoke',op,offset,count,opts);assert.equal(r.seq,++seq);assert.equal(r.shared,true);
    if(browserMode)assert.equal(r.isolated,true);return r;
  }
  const start=await call('receipt'),payload=Array.from({length:8273},(_,i)=>(i*23+9)%256),offset=4096-17;
  let r=await io(1,offset,payload.length,{payload});
  assert.equal(r.ret,0);assert.ok(r.unchanged);const committed=await call('receipt');assert.equal(committed.generation,start.generation+1);
  pass('Real WASM import writes guest bytes across block boundaries through the durable mailbox');
  r=await io(2,0,0);assert.equal(r.ret,0);assert.ok(r.unchanged);
  for(let i=0;i<3;i++)assert.deepEqual(await call('verify',i,offset,payload.length),payload);
  pass('Flush confirms exact committed guest bytes independently on all three real providers');
  r=await io(0,offset,payload.length);assert.equal(r.ret,0);assert.deepEqual(r.data,payload);
  pass('Same WASM instance reads exact guest-written bytes');
  r=await io(0,32767,2);assert.equal(r.ret,-5);assert.ok(r.unchanged);
  r=await io(1,0,2,{dest:pages*65536-1,payload:[2,3]});assert.equal(r.ret,-5);assert.deepEqual(await call('receipt'),committed);
  pass('Disk and shared-memory bounds reject invalid I/O without changing receipt');
  await call('delay',true);
  r=await io(1,0,512,{payload:Array(512).fill(200),timeout:200});assert.equal(r.ret,-110);
  const delayed=await call('delay',false);assert.ok(delayed>0);assert.deepEqual(await call('receipt'),committed);
  pass('Late successful storage stage cannot publish a receipt after the WASM write timed out');
  await Promise.all(providers.slice(0,2).map(p=>stop(p.child)));
  assert.ok(providers.slice(0,2).every(p=>p.child.signalCode==='SIGKILL'));
  for(const p of providerInfo.slice(0,2))await assert.rejects(disk.httpProvider(p).get(committed.manifest));
  r=await io(0,offset,payload.length);assert.equal(r.ret,0);assert.deepEqual(r.data,payload);
  pass('Two actual provider processes killed; the same live WASM worker reads from sole survivor');
  r=await io(1,0,512,{payload:Array(512).fill(201)});assert.equal(r.ret,-5);assert.deepEqual(await call('receipt'),committed);
  r=await io(2,0,0);assert.equal(r.ret,-5);
  pass('Write and flush fail closed with fewer than three verified replicas');
  assert.deepEqual(await call('repair'),committed);
  for(let i=2;i<5;i++)assert.deepEqual(await call('verify',i,offset,payload.length),payload);
  pass('Repair restores identical committed receipt and data to two replacement providers');
  r=await io(1,0,512,{payload:Array(512).fill(202)});assert.equal(r.ret,0);
  r=await io(2,0,0);assert.equal(r.ret,0);
  r=await io(0,0,512);assert.equal(r.ret,0);assert.deepEqual(r.data,Array(512).fill(202));
  const next=await call('receipt');assert.equal(next.generation,committed.generation+1);
  for(let i=2;i<5;i++)assert.deepEqual(await call('verify',i,0,512),Array(512).fill(202));
  pass('Same worker resumes writes, flush and exact readback after repair');
  r=await io(0,0,512,{token:'0'.repeat(32),timeout:80});assert.equal(r.ret,-110);assert.ok(r.unchanged);
  pass('Unknown disk session token cannot access any disk');
  console.log('GENESIS_WRITABLE_WASM_ABI_PROOF',JSON.stringify({passed:checks.length,checks,browserExecuted:browserMode,wasmExecuted:true,workerOperations:seq,terminatedPids:providers.slice(0,2).map(p=>p.pid),replicasBefore:3,replicasAfterLoss:1,replicasAfterRepair:3,qemuCompiled:false,guestBooted:false,physicalDevices:1},null,2));
}finally{
  if(page)await page.evaluate(()=>{window.probe?.close();window.restore?.();}).catch(()=>{});
  session?.close();await worker?.terminate();await browser?.close();
  await Promise.allSettled(children.map(stop));await rm(tmp,{recursive:true,force:true});server.close();
}
