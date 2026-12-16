// Genesis V146: same-agent-cluster worker-to-Genesis ISO mailbox.
// Browser dedicated workers use direct Worker messages. The Node regression
// harness retains BroadcastChannel. Both share the same validated read handler.
const genesisDirectSessions=new Map();
const genesisAttachedWorkers=new WeakSet();
const genesisDirectCommand='genesis-iso-read-v146';

// Attach before Emscripten sets its ordinary worker.onmessage handler. Ignore
// every unrelated message, and consume only our block-driver command.
function attachGenesisISOToWorker(worker){
  if(genesisAttachedWorkers.has(worker))return worker;
  worker.addEventListener('message',event=>{
    const m=event.data;
    if(m?.cmd!==genesisDirectCommand)return;
    event.stopImmediatePropagation();
    if(typeof m.token!=='string'||! /^[0-9a-f]{32}$/.test(m.token))return;
    const serve=genesisDirectSessions.get(m.token);
    if(serve)void serve(m);
  },{capture:true});
  genesisAttachedWorkers.add(worker);
  return worker;
}

// Emscripten 3.1.50 allocates its pthreads through the page's Worker
// constructor. Install this before createQEMU; keep it through the VM session
// so later pthread allocations receive the same direct mailbox listener.
function installGenesisISOWorkerBridge(){
  const NativeWorker=globalThis.Worker;
  if(typeof NativeWorker!=='function')throw Error('Browser Worker unavailable');
  class GenesisWorker extends NativeWorker{
    constructor(...args){super(...args);attachGenesisISOToWorker(this);}
  }
  globalThis.Worker=GenesisWorker;
  return ()=>{if(globalThis.Worker===GenesisWorker)globalThis.Worker=NativeWorker;};
}

// A 4-byte atomic status precedes the reply bytes: 0 pending, 1 success,
// -1 failure, -2 caller timed out. Nothing is sent to external network peers
// except through the existing Genesis ISO fabric API.
function createGenesisISOMailbox(iso) {
  if (!Number.isSafeInteger(iso.size) || iso.size <= 0 || iso.size > 64*1024*1024 || iso.size % 512)
    throw Error('Invalid sector-aligned ISO geometry');
  const browser=typeof window !== 'undefined';
  if (browser && !globalThis.crossOriginIsolated)
    throw Error('QEMU mailbox requires an HTTPS cross-origin-isolated page (COOP/COEP)');
  if (typeof SharedArrayBuffer === 'undefined' || (!browser && typeof BroadcastChannel === 'undefined'))
    throw Error('Shared memory mailbox unavailable');
  const token=Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,'0')).join('');
  const channel=browser?null:new BroadcastChannel('genesis-iso-v145:'+token);
  const pending=new Set();
  let closed=false;
  const finish=(flag,status)=>{
    if(Atomics.compareExchange(flag,0,0,status)===0) Atomics.notify(flag,0);
  };
  const serve=async m=>{
    if(!m || !(m.buffer instanceof SharedArrayBuffer) || m.buffer.byteLength<4) return;
    const flag=new Int32Array(m.buffer,0,1);
    if(Atomics.load(flag,0)!==0) return;
    if(closed || m.op!=='read' || !Number.isSafeInteger(m.offset) || !Number.isSafeInteger(m.length) ||
       m.offset<0 || m.length<1 || m.length>1024*1024 || m.offset>iso.size ||
       m.length>iso.size-m.offset || m.buffer.byteLength!==4+m.length || pending.size>=16){
      finish(flag,-1); return;
    }
    pending.add(flag);
    try {
      const data=await iso.pread(m.offset,m.length);
      if(closed || !(data instanceof Uint8Array) || data.length!==m.length) throw Error('Incomplete ISO read');
      if(Atomics.load(flag,0)===0){
        new Uint8Array(m.buffer,4).set(data);
        finish(flag,1);
      }
    } catch { finish(flag,-1); }
    finally { pending.delete(flag); }
  };
  if(browser)genesisDirectSessions.set(token,serve);
  else channel.onmessage=({data:m})=>{void serve(m);};
  return Object.freeze({
    uri:'genesis-iso://'+token+'/'+iso.size,token,size:iso.size,sha256:iso.sha256,
    close(){if(closed)return;closed=true;if(browser)genesisDirectSessions.delete(token);channel?.close();for(const flag of pending)finish(flag,-1);pending.clear();}
  });
}
