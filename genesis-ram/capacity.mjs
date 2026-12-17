import {encode,decode,PAGE,WIDTH} from './pages.mjs';
import {sha256} from '../genesis-storage/disk.mjs';
const require=(v,m)=>{if(!v)throw Error(m);};
const MiB=1024*1024;
async function request(peer,first,count,payload){
  const body=new Uint8Array(6+(payload?.length||0));
  body[0]=payload?1:0;body[1]=count;new DataView(body.buffer).setUint32(2,first,true);
  if(payload)body.set(payload,6);
  const response=await fetch(peer.url+'/slots',{method:'POST',body,
    headers:{Authorization:'Bearer '+peer.token},signal:AbortSignal.timeout(8000)});
  require(response.ok&&Number(response.headers.get('content-length'))===count*WIDTH,'Bad RAM batch response');
  const bytes=new Uint8Array(await response.arrayBuffer());
  require(bytes.length===count*WIDTH,'Truncated RAM batch');
  if(payload)require(bytes.every((x,i)=>x===payload[i]),'Wrong RAM batch readback');
  return bytes;
}
export function capacityStore(peers,report){
  require(peers.length===5&&new Set(peers.map(p=>p.id)).size===5,'Five active peers required');
  const hashes=new Map(),reads=new Set();
  const state=report.capacity={writtenSlots:0,readSlots:0,puts:0,gets:0};
  async function write(first,bytes){
    const count=bytes.length/PAGE;
    require(Number.isInteger(count)&&count>0&&count<=16,'Invalid batch');
    const groups=peers.map(()=>new Uint8Array(count*WIDTH)),sums=[];
    for(let i=0;i<count;i++){
      const page=bytes.subarray(i*PAGE,(i+1)*PAGE);
      encode(page).forEach((s,j)=>groups[j].set(s,i*WIDTH));
      sums.push(sha256(page));
    }
    const [digests]=await Promise.all([Promise.all(sums),...peers.map((p,j)=>request(p,first,count,groups[j]))]);
    digests.forEach((h,i)=>hashes.set(first+i,h));
    state.writtenSlots=hashes.size;state.puts++;
  }
  async function read(first,count){
    const replies=await Promise.allSettled(peers.map(p=>request(p,first,count)));
    const valid=replies.flatMap((r,index)=>r.status==='fulfilled'?[{index,data:r.value}]:[]);
    require(valid.length>=3,'Missing RAM batch quorum');
    const output=new Uint8Array(count*PAGE);
    await Promise.all(Array.from({length:count},async(_,i)=>{
      const parts=valid.map(({index,data})=>({index,data:data.subarray(i*WIDTH,(i+1)*WIDTH)}));
      for(let a=0;a<parts.length-2;a++)for(let b=a+1;b<parts.length-1;b++)for(let c=b+1;c<parts.length;c++){
        const page=decode([parts[a],parts[b],parts[c]]);
        if(await sha256(page)===hashes.get(first+i)){
          output.set(page,i*PAGE);reads.add(first+i);return;
        }
      }
      throw Error('Unverified capacity page');
    }));
    state.readSlots=reads.size;state.gets++;
    return output;
  }
  function verify(serial){
    const lines=serial.split(/\r?\n/).slice(0,-1).filter(l=>l.startsWith('GENESIS_PRESSURE_'));
    const start=lines[0]?.match(/^GENESIS_PRESSURE_BEGIN usable=(\d+) swap=(\d+)$/);
    const peak=lines[1]?.match(/^GENESIS_PRESSURE_FULL pages=69632 swapDelta=(\d+)$/);
    const done=lines[2]?.match(/^GENESIS_PRESSURE_VERIFIED bytes=285212672 faults=([1-9]\d*)$/);
    require(lines.length===3&&start&&peak&&done,'Incomplete pressure evidence');
    require(+start[1]>0&&+start[1]<=256*MiB&&+peak[1]>=16*MiB&&+peak[1]<=+start[2],'Insufficient swap usage');
    require(hashes.size>=4096&&reads.size>=4096,'Insufficient distinct capacity slots');
    Object.assign(state,{usableBytes:+start[1],swapBytes:+start[2],swapDelta:+peak[1],majorFaults:+done[1],
      assignedMiB:256,verifiedMiB:272,passed:true});
  }
  return {read,write,has:n=>hashes.has(n),verify};
}
