import {encode,decode,PAGE,WIDTH} from './pages.mjs';
import {sha256} from '../genesis-storage/disk.mjs';
const require=(v,m)=>{if(!v)throw Error(m);};
const MiB=1024*1024;
const identity=p=>p.sessionId??p.pid;
async function request(peer,first,count,payload){
  const bytes=peer.sessionId?await peer.batch(first,count,payload):await httpBatch(peer,first,count,payload);
  require(bytes.length===count*WIDTH,'Truncated RAM batch');
  if(payload)require(bytes.every((x,i)=>x===payload[i]),'Wrong RAM batch readback');
  return bytes;
}
async function httpBatch(peer,first,count,payload){
  const body=new Uint8Array(6+(payload?.length||0));
  body[0]=payload?1:0;body[1]=count;new DataView(body.buffer).setUint32(2,first,true);
  if(payload)body.set(payload,6);
  const response=await fetch(peer.url+'/slots',{method:'POST',body,
    headers:{Authorization:'Bearer '+peer.token},signal:AbortSignal.timeout(8000)});
  require(response.ok&&Number(response.headers.get('content-length'))===count*WIDTH,'Bad RAM batch response');
  return new Uint8Array(await response.arrayBuffer());
}
export function capacityStore(peers,report,lossTest=null){
  require(peers.length===5&&new Set(peers.map(p=>p.id)).size===5,'Five active peers required');
  const hashes=new Map(),reads=new Set();
  const state=report.capacity={writtenSlots:0,readSlots:0,puts:0,gets:0};
  // The mailbox serializes all requests. Keep the shard positions of
  // survivors fixed while the two missing positions are rebuilt.
  const all=[0,1,2,3,4];
  let survivors=[0,1,4],replacements=[2,3],fenced=false;
  const witnesses=()=>[...replacements,...survivors.slice(replacements.length-3)];
  const pending=new Set(),degraded=new Set();
  let queue=[],cursor=0;
  Object.assign(state,{lost:[],repaired:0,replacedByWrite:0,degradedReads:0,
    verifiedWithSpares:0,readsAfterLoss:0,writesAfterLoss:0});
  async function inject(failed){
    const next=lossTest.spares;
    require(next.length===2&&new Set([...peers,...next].map(identity)).size===7,'Need independent replacement providers');
    if(failed){
      replacements=failed;
      survivors=all.filter(i=>!failed.includes(i));
      // Do not treat a rejection from a still-responsive peer as a loss.
      await Promise.all(failed.map(i=>peers[i].disconnected()));
    }
    const lost=failed?failed.map(i=>identity(peers[i])):await lossTest.kill();
    require(lost.length===replacements.length&&lost.every((pid,i)=>pid===identity(peers[replacements[i]])),'Wrong capacity providers lost');
    state.lost=lost;state.spares=next.slice(0,lost.length).map(identity);
    state.slotsAtLoss=hashes.size;state.readsAtLoss=state.gets;
    state.writesAtLoss=state.puts;state.trigger=lossTest.trigger||'read';
    queue=[...hashes.keys()].sort((a,b)=>a-b);
    queue.forEach(n=>pending.add(n));
    state.pendingSlots=pending.size;
    peers=peers.slice();
    replacements.forEach((j,i)=>{peers[j]=next[i];});
  }
  async function write(first,bytes){
    require(!fenced,'Capacity store fenced');
    try{await commit(first,bytes);}
    catch(error){fenced=true;state.fenced=true;throw error;}
  }
  async function commit(first,bytes){
    const count=bytes.length/PAGE;
    require(Number.isInteger(count)&&count>0&&count<=16,'Invalid batch');
    if(lossTest?.trigger==='write'&&!state.lost.length&&hashes.size>=lossTest.threshold)await inject();
    const groups=peers.map(()=>new Uint8Array(count*WIDTH)),sums=[];
    for(let i=0;i<count;i++){
      const page=bytes.subarray(i*PAGE,(i+1)*PAGE);
      encode(page).forEach((s,j)=>groups[j].set(s,i*WIDTH));
      sums.push(sha256(page));
    }
    const [digests,acks]=await Promise.all([Promise.all(sums),
      Promise.allSettled(peers.map((p,j)=>request(p,first,count,groups[j])))]);
    const failed=all.filter(j=>acks[j].status==='rejected');
    if(failed.length){
      if(lossTest?.trigger!=='inflight'||state.lost.length||failed.length>2)throw acks[failed[0]].reason;
      // The original shard buffers stay private to this serialized write.
      // Never fetch a partly overwritten batch to determine its version.
      await inject(failed);
      await Promise.all(failed.map(j=>request(peers[j],first,count,groups[j])));
      await reconstruct(first,count,witnesses(),digests);
      state.recoveredWrite={first,count,originalAcks:5-failed.length,
        replacementAcks:failed.length,verifiedPages:count};
    }
    digests.forEach((h,i)=>hashes.set(first+i,h));
    if(state.lost.length){
      state.writesAfterLoss++;
      for(let i=0;i<count;i++)if(pending.delete(first+i))state.replacedByWrite++;
    }
    state.writtenSlots=hashes.size;state.puts++;
    // Pressure fills issue thousands of encoded writes on the page thread.
    // Yield so the pinned QEMU workers can keep the guest moving.
    if((state.puts&3)===0)await new Promise(r=>setTimeout(r,0));
  }
  async function reconstruct(first,count,indices,expected){
    const replies=await Promise.allSettled(indices.map(j=>request(peers[j],first,count)));
    const valid=replies.flatMap((r,index)=>r.status==='fulfilled'?[{index:indices[index],data:r.value}]:[]);
    require(valid.length>=3,'Missing RAM batch quorum');
    const output=new Uint8Array(count*PAGE);
    await Promise.all(Array.from({length:count},async(_,i)=>{
      const parts=valid.map(({index,data})=>({index,data:data.subarray(i*WIDTH,(i+1)*WIDTH)}));
      for(let a=0;a<parts.length-2;a++)for(let b=a+1;b<parts.length-1;b++)for(let c=b+1;c<parts.length;c++){
        const page=decode([parts[a],parts[b],parts[c]]);
        if(await sha256(page)===(expected?expected[i]:hashes.get(first+i))){
          output.set(page,i*PAGE);return;
        }
      }
      throw Error('Unverified capacity page');
    }));
    return output;
  }
  async function rebuild(){
    while(cursor<queue.length&&!pending.has(queue[cursor]))cursor++;
    if(cursor===queue.length)return;
    const first=queue[cursor++];
    let count=1;
    while(count<16&&queue[cursor]===first+count&&pending.has(first+count)){count++;cursor++;}
    const data=await reconstruct(first,count,survivors);
    const groups=replacements.map(()=>new Uint8Array(count*WIDTH));
    for(let i=0;i<count;i++){
      const parts=encode(data.subarray(i*PAGE,(i+1)*PAGE));
      replacements.forEach((j,k)=>groups[k].set(parts[j],i*WIDTH));
    }
    await Promise.all(replacements.map((j,k)=>request(peers[j],first,count,groups[k])));
    // Force a separate read using both new shards and only one survivor.
    await reconstruct(first,count,witnesses());
    state.verifiedWithSpares+=count;
    for(let i=0;i<count;i++)pending.delete(first+i);
    state.repaired+=count;
    state.pendingSlots=pending.size;
  }
  async function read(first,count){
    require(!fenced,'Capacity store fenced');
    if(lossTest&&(lossTest.trigger??'read')==='read'&&!state.lost.length&&hashes.size>=lossTest.threshold)await inject();
    const missing=Array.from({length:count},(_,i)=>first+i).filter(n=>pending.has(n));
    const output=await reconstruct(first,count,missing.length?survivors:all);
    for(let i=0;i<count;i++)reads.add(first+i);
    state.readSlots=reads.size;state.gets++;
    if(state.lost.length){
      state.readsAfterLoss++;
      missing.forEach(n=>degraded.add(n));
      state.degradedReads=degraded.size;
      // Bound repair work per I/O. Leave the first 128 distinct
      // degraded reads entirely dependent on the three survivors.
      if(degraded.size>=lossTest.minimum){
        await rebuild();await rebuild();
      }
    }
    return output;
  }
  async function finishRepair(){
    require(!fenced&&state.lost.length===replacements.length&&degraded.size>=lossTest.minimum,'Missing degraded guest reads');
    state.repairedDuringIO=state.repaired;
    let sweeps=0;
    while(pending.size){
      await rebuild();
      state.pendingSlots=pending.size;
      // Yield between sweeps so guest I/O and heartbeats stay scheduled.
      if((++sweeps)%4===0)await new Promise(r=>setTimeout(r,0));
    }
    require(state.repaired>0&&state.repaired+state.replacedByWrite===state.slotsAtLoss&&
      state.verifiedWithSpares===state.repaired,'Incomplete capacity repair');
    state.pendingSlots=0;
    state.redundancyRestored=true;
  }
  function verify(serial){
    const lines=serial.split(/\r?\n/).slice(0,-1).filter(l=>l.startsWith('GENESIS_PRESSURE_'));
    const start=lines[0]?.match(/^GENESIS_PRESSURE_BEGIN usable=(\d+) swap=(\d+)$/);
    const peak=lines[1]?.match(/^GENESIS_PRESSURE_FULL pages=69632 swapDelta=(\d+)$/);
    const done=lines[2]?.match(/^GENESIS_PRESSURE_VERIFIED bytes=285212672 faults=([1-9]\d*)$/);
    require(lines.length===3&&start&&peak&&done,'Incomplete pressure evidence');
    require(+start[1]>0&&+start[1]<=256*MiB&&+peak[1]>=16*MiB&&+peak[1]<=+start[2],'Insufficient swap usage');
    require(hashes.size>=4096&&reads.size>=4096,'Insufficient distinct capacity slots');
    if(lossTest?.trigger==='inflight')require(state.recoveredWrite&&state.writesAfterLoss>1,'No progress after interrupted write');
    if(['inflight','write'].includes(lossTest?.trigger))require(state.writesAfterLoss>0&&state.writtenSlots>state.slotsAtLoss,'Missing pressure writes after loss');
    if(lossTest)require(state.redundancyRestored&&state.repairedDuringIO>0,'No live capacity repair');
    Object.assign(state,{usableBytes:+start[1],swapBytes:+start[2],swapDelta:+peak[1],majorFaults:+done[1],
      assignedMiB:256,verifiedMiB:272,passed:true});
  }
  return {read,write,active:()=>peers.slice(),finishRepair,has:n=>hashes.has(n),verify};
}
