// Writable QEMU disk mailbox. ISO transport stays unchanged. The owner page
// serializes guest operations and repair against an explicit immutable receipt.
import {describeDisk,readDisk,writeDisk,repairDisk,inspectReplica} from '../disk.mjs';
const sessions=new Map(),attached=new WeakSet();
export const DISK_COMMAND='genesis-disk-io-v146',MAX_IO=64*1024;
export function attachGenesisDiskToWorker(worker){
  if(attached.has(worker))return worker;
  worker.addEventListener('message',event=>{
    const m=event.data;
    if(m?.cmd!==DISK_COMMAND)return;
    event.stopImmediatePropagation();
    if(typeof m.token==='string'&&/^[0-9a-f]{32}$/.test(m.token))void sessions.get(m.token)?.(m);
  },{capture:true});
  attached.add(worker);return worker;
}
export function installGenesisDiskWorkerBridge(){
  const Original=globalThis.Worker;
  if(typeof Original!=='function')throw Error('Worker unavailable');
  class DiskWorker extends Original{constructor(...args){super(...args);attachGenesisDiskToWorker(this);}}
  globalThis.Worker=DiskWorker;
  return ()=>{if(globalThis.Worker===DiskWorker)globalThis.Worker=Original;};
}
export async function createGenesisDiskMailbox({receipt,providers,authority=null,onOperation=()=>{},controlGateOffset=null}){
  const browser=typeof window!=='undefined';
  if(browser&&!crossOriginIsolated)throw Error('Disk requires cross-origin isolation');
  if(!Array.isArray(providers)||providers.length!==3||new Set(providers.map(p=>p.id)).size!==3)throw Error('Three distinct providers required');
  let peers=[...providers],current=Object.freeze({...receipt});
  const {size}=await describeDisk(current,peers);
  if(controlGateOffset!==null&&(!Number.isSafeInteger(controlGateOffset)||controlGateOffset<0||controlGateOffset%4096||controlGateOffset+4096>size))
    throw Error('Invalid test gate offset');
  let repaired=false,gateWritten=false;
  // Diagnostics only; successful I/O must not depend on a reporting callback.
  function observed(m){try{onOperation({op:m.op,offset:m.offset,length:m.length,generation:current.generation});}catch{}}

  const token=[...crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('');
  const channel=browser?null:new BroadcastChannel('genesis-disk-v146:'+token);
  let fenced=false,closed=false,tail=Promise.resolve();
  const pending=new Map();
  const finish=(flag,status)=>{
    const won=Atomics.compareExchange(flag,0,0,status)===0;
    if(won)Atomics.notify(flag,0);
    return won;
  };
  function queue(action){
    const next=tail.then(()=>{if(closed||fenced)throw Error('Disk session closed or requires recovery');return action();});
    tail=next.catch(()=>{});
    return next;
  }
  async function serve(m){
    if(!m||!(m.buffer instanceof SharedArrayBuffer)||m.buffer.byteLength<4)return;
    const flag=new Int32Array(m.buffer,0,1);
    if(Atomics.load(flag,0)!==0)return;
    // Reject duplicate delivery without poisoning the original operation.
    if(pending.has(m.buffer))return;
    const flush=m.op==='flush',rw=m.op==='read'||m.op==='write';
    if(closed||(!flush&&!rw)||!Number.isSafeInteger(m.offset)||!Number.isSafeInteger(m.length)||
      (flush?(m.offset!==0||m.length!==0):(m.offset<0||m.length<1||m.length>MAX_IO||m.offset>size||m.length>size-m.offset))||
      m.buffer.byteLength!==4+m.length||pending.size>=16){finish(flag,-1);return;}
    // Snapshot write payload before waiting in the queue; guest bytes cannot
    // change underneath the hash verification or future operations.
    const payload=m.op==='write'?new Uint8Array(m.buffer,4).slice():null;
    pending.set(m.buffer,flag);
    try{
      await queue(async()=>{
        if(Atomics.load(flag,0)!==0)return;
        if(m.op==='read'){
          const bytes=await readDisk(current,m.offset,m.length,peers);
          if(closed||bytes.length!==m.length)throw Error('Incomplete disk read');
          if(Atomics.load(flag,0)===0){new Uint8Array(m.buffer,4).set(bytes);if(finish(flag,1))observed(m);}
        }else if(m.op==='write'){
          const candidate=await writeDisk(current,m.offset,payload,peers);
          if(closed||Atomics.load(flag,0)!==0)return;
          // A timeout during consensus can leave a chosen write. Block
          // every subsequent operation until a fresh session recovers.
          if(authority){fenced=true;await authority.commit(candidate);}
          if(!closed&&Atomics.compareExchange(flag,0,0,1)===0){
            current=candidate;fenced=false;observed(m);Atomics.notify(flag,0);
          }
        }else{
          // Write-through: all previous successful writes are durable. Flush
          // verifies the exact current generation on every configured replica.
          await Promise.all(peers.map(p=>inspectReplica(current,p)));
          if(authority){fenced=true;await authority.check(current);fenced=false;}
          if(!closed&&finish(flag,1))observed(m);
        }
      });
    }catch{finish(flag,-1);}
    finally{pending.delete(m.buffer);}
  }
  if(browser)sessions.set(token,serve);
  else channel.onmessage=({data})=>void serve(data);
  return Object.freeze({
    token,size,uri:'genesis-disk://'+token+'/'+size,
    receipt:()=>{if(fenced)throw Error('Disk requires recovery');return current;},
    verifyHead:()=>queue(async()=>{
      if(!authority)throw Error('No disk authority');
      fenced=true;await authority.check(current);fenced=false;return current;
    }),
    repair(target){return queue(async()=>{
      const replacement=[...target];
      const recovered=await repairDisk(current,peers,replacement);
      if(closed)throw Error('Disk session closed');
      if(recovered.manifest!==current.manifest)throw Error('Repair changed current disk receipt');
      peers=replacement;repaired=true;return recovered;
    });},
    // Test-only reserved control block; never counts as a guest write.
    // It cannot be written until a repair has completed, or written twice.
    writeControlGate(data){
      if(controlGateOffset===null||!(data instanceof Uint8Array)||data.length!==4096)throw Error('No configured test gate');
      const payload=data.slice();
      return queue(async()=>{
        if(!repaired||gateWritten)throw Error('Test gate requires completed repair and is single-use');
        const candidate=await writeDisk(current,controlGateOffset,payload,peers);
        if(closed)throw Error('Disk session closed');
        if(authority){fenced=true;await authority.commit(candidate);fenced=false;}
        if(closed)throw Error('Disk session closed');
        current=candidate;gateWritten=true;return current;
      });
    },
    idle:()=>tail,
    close(){if(closed)return;closed=true;if(browser)sessions.delete(token);channel?.close();
      for(const flag of pending.values())finish(flag,-1);}
  });
}

// Use the existing QEMU worker transport with an independent volatile backend.
export function attachVolatileDevice(size,transfer){
  if(!Number.isSafeInteger(size)||size<4096||size>192*1024*1024||size%4096)throw Error('Invalid volatile geometry');
  const token=crypto.randomUUID().replaceAll('-','');
  let tail=Promise.resolve(),closed=false,fenced=false;
  function receive({buffer,op,length,offset}){
    if(!(buffer instanceof SharedArrayBuffer)||buffer.byteLength<4)return;
    const flag=new Int32Array(buffer,0,1);
    function finish(code){
      if(Atomics.compareExchange(flag,0,0,code)!==0)return false;
      Atomics.notify(flag,0);return true;
    }
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||buffer.byteLength!==4+length||
       (op==='flush'?offset!==0||length!==0:
       !['read','write'].includes(op)||offset<0||length<1||length>MAX_IO||offset>size-length)){
      finish(-1);return;
    }
    const payload=op==='write'?new Uint8Array(buffer,4).slice():null;
    tail=tail.then(async()=>{
      if(closed||fenced||Atomics.load(flag,0)!==0){finish(-1);return;}
      const result=await transfer(op,offset,length,payload);
      if(closed)throw Error('Closed volatile device');
      if(op==='read'){
        if(!(result instanceof Uint8Array)||result.length!==length)throw Error('Short volatile read');
        if(Atomics.load(flag,0)===0)new Uint8Array(buffer,4).set(result);
      }
      if(!finish(1)&&op==='write')fenced=true;
    }).catch(()=>{fenced=true;finish(-1);});
  }
  sessions.set(token,receive);
  return {uri:'genesis-disk://'+token+'/'+size,close(){closed=true;sessions.delete(token);}};
}
