// Unit test of browser-only host routing and Worker interception. The separate
// Chromium workflow executes the real WebAssembly import in a real Worker.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
class WorkerStub{
  constructor(){this.listeners=[];}
  addEventListener(type,listener,options){assert.equal(type,'message');this.listeners.push({listener,capture:!!options?.capture});}
  deliver(data){
    let consumed=false;
    const event={data,stopImmediatePropagation(){consumed=true;}};
    for(const entry of [...this.listeners].sort((a,b)=>Number(b.capture)-Number(a.capture))){
      entry.listener(event);if(consumed)break;
    }
    return consumed;
  }
}
const env={crossOriginIsolated:true,Worker:WorkerStub};
const source=fs.readFileSync(path.join(__dirname,'mailbox-host.js'),'utf8');
const {createGenesisISOMailbox,attachGenesisISOToWorker,installGenesisISOWorkerBridge}=new Function('window','globalThis',source+';return {createGenesisISOMailbox,attachGenesisISOToWorker,installGenesisISOWorkerBridge};')({},env);
const fixture=value=>({size:4096,sha256:'0'.repeat(64),async pread(_o,n){return new Uint8Array(n).fill(value);}});
function request(token,offset=0,length=512){
  const buffer=new SharedArrayBuffer(4+length);
  return {cmd:'genesis-iso-read-v146',token,op:'read',offset,length,buffer};
}
function status(m){return Atomics.load(new Int32Array(m.buffer,0,1),0);}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  let passed=0;const check=(ok,label)=>{assert.ok(ok,label);passed++;console.log('PASS:',label);};
  const restore=installGenesisISOWorkerBridge(),a=createGenesisISOMailbox(fixture(11)),b=createGenesisISOMailbox(fixture(22));
  try{
    const worker=new env.Worker();let regular=0;worker.addEventListener('message',()=>regular++,{capture:false});
    check(worker instanceof WorkerStub&&worker.listeners.length===2,'Worker constructor retains native type and installs capture listener');
    attachGenesisISOToWorker(worker);
    check(worker.listeners.length===2,'Repeated attachment is idempotent');
    check(!worker.deliver({cmd:'loaded'})&&regular===1,'Unrelated Emscripten commands pass through unchanged');
    const one=request(a.token),two=request(b.token);
    check(worker.deliver(one)&&worker.deliver(two)&&regular===1,'Genesis read messages are intercepted before ordinary runtime handling');
    await settle();
    check(status(one)===1&&new Uint8Array(one.buffer,4).every(v=>v===11),'First session receives exact routed bytes');
    check(status(two)===1&&new Uint8Array(two.buffer,4).every(v=>v===22),'Separate session receives its own bytes without cross-routing');
    const invalid=request(a.token,4095,2);worker.deliver(invalid);await settle();
    check(status(invalid)===-1&&new Uint8Array(invalid.buffer,4).every(v=>v===0),'Out-of-range browser request fails closed');
    const unknown=request('f'.repeat(32));worker.deliver(unknown);await settle();
    check(status(unknown)===0,'Unrecognized token is not routed or acknowledged');
    a.close();const stale=request(a.token);worker.deliver(stale);await settle();
    check(status(stale)===0,'Closed session is no longer routed');
    restore();check(env.Worker===WorkerStub,'Original Worker constructor restored');
  }finally{a.close();b.close();restore();}
  console.log(passed+' checks passed (simulated browser host routing, not actual Chromium)');
})().catch(error=>{console.error(error);process.exitCode=1;});
