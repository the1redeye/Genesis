// Trusted lab signalling exchanges only session descriptions. All shard
// traffic uses reliable ordered binary WebRTC data channels.
import {WIDTH} from '../genesis-ram/pages.mjs';
import {sha256} from '../genesis-storage/disk.mjs';
const label='genesis-shards-v1',HEADER=37,limit=128;
const check=(ok,why)=>{if(!ok)throw Error(why)};
function waitFor(target,event,ready,ms=15000){
  return new Promise((resolve,reject)=>{
    const finish=()=>{target.removeEventListener(event,watch);clearTimeout(timer);};
    const watch=()=>{if(ready()){finish();resolve();}};
    const timer=setTimeout(()=>{finish();reject(Error('RTC timeout waiting for '+event));},ms);
    target.addEventListener(event,watch);watch();
  });
}
function connection(){return new RTCPeerConnection({iceServers:[]});}
async function local(pc,description){
  await pc.setLocalDescription(description);
  await waitFor(pc,'icegatheringstatechange',()=>pc.iceGatheringState==='complete');
  check(pc.localDescription.sdp.includes('a=candidate:'),'Missing local ICE candidates');
  return pc.localDescription.toJSON();
}
function bindProvider(dc,stats){
  const objects=new Map(),slots=new Map();
  dc.binaryType='arraybuffer';
  let busy=0;
  dc.onmessage=async({data})=>{
    if(++busy>16){dc.close();return;}
    try{
      if(data instanceof ArrayBuffer&&data.byteLength>=10){
        const frame=new Uint8Array(data),op=frame[4];
        if(op===3||op===4){
          const count=frame[5],first=new DataView(data).getUint32(6);
          check(count>=1&&count<=16&&first>=1&&first+count<=49152,'Slot range');
          check(frame.length===10+(op===4?count*WIDTH:0),'Slot frame size');
          const reply=new Uint8Array(5+count*WIDTH);
          reply.set(frame.subarray(0,5));
          for(let i=0;i<count;i++){
            const offset=i*WIDTH;
            if(op===4)slots.set(first+i,frame.slice(10+offset,10+offset+WIDTH));
            const part=slots.get(first+i);check(part,'Unknown slot');
            reply.set(part,5+offset);
          }
          stats[op===4?'slotWrites':'slotReads']+=count;
          stats.slots=slots.size;
          dc.send(reply);return;
        }
      }
      check(data instanceof ArrayBuffer&&(data.byteLength===HEADER||data.byteLength===HEADER+WIDTH),'Frame size');
      const view=new Uint8Array(data),op=view[4];
      const hash=Array.from(view.subarray(5,HEADER),x=>x.toString(16).padStart(2,'0')).join('');
      if(op===2&&view.length===HEADER){dc.send(view);return;}
      let payload;
      if(op===1&&view.length===HEADER+WIDTH){
        const bytes=view.slice(HEADER);
        check(await sha256(bytes)===hash,'Shard digest');
        check(objects.has(hash)||objects.size<limit,'Peer capacity');
        objects.set(hash,bytes);stats.puts++;stats.objects=objects.size;
      }else if(op===0&&view.length===HEADER){
        payload=objects.get(hash);check(payload,'Unknown shard');stats.gets++;
      }else throw Error('Invalid operation');
      const reply=new Uint8Array(5+(payload?.length||0));
      reply.set(view.subarray(0,5));if(payload)reply.set(payload,5);
      dc.send(reply);
    }catch{
      if(data instanceof ArrayBuffer&&data.byteLength>=5&&dc.readyState==='open'){
        const err=new Uint8Array(data.slice(0,5));err[4]=255;dc.send(err);
      }else dc.close();
    }finally{busy--;}
  };
}
export async function answer(offer){
  const pc=connection(),stats={objects:0,gets:0,puts:0,slotReads:0,slotWrites:0};
  let channel;
  pc.ondatachannel=({channel:dc})=>{
    if(channel||dc.label!==label){dc.close();return;}
    channel=dc;bindProvider(dc,stats);
  };
  const description=await (async()=>{
    await pc.setRemoteDescription(offer);return local(pc,await pc.createAnswer());
  })();
  return {description,stats,close:()=>pc.close()};
}
async function connect(id,signal){
  const pc=connection(),dc=pc.createDataChannel(label,{ordered:true}),pending=new Map();
  dc.binaryType='arraybuffer';
  const stats={id,gets:0,puts:0,slotReads:0,slotWrites:0};
  let seq=0;
  function rejectAll(){
    for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('RTC peer closed'));}
    pending.clear();
  }
  dc.onclose=rejectAll;dc.onerror=rejectAll;
  dc.onmessage=({data})=>{
    if(!(data instanceof ArrayBuffer)||data.byteLength<5){dc.close();return;}
    const n=new DataView(data).getUint32(0),p=pending.get(n);
    if(!p)return;
    clearTimeout(p.timer);pending.delete(n);
    if(p.op===2){
      if(data.byteLength===HEADER&&new Uint8Array(data).every((x,i)=>x===p.frame[i]))p.resolve(true);
      else p.resolve(false);
      return;
    }
    if(p.op===3||p.op===4){
      if(data.byteLength!==5+p.count*WIDTH||new Uint8Array(data)[4]!==p.op){
        p.reject(Error('Rejected RTC slot response'));return;
      }
      stats[p.op===4?'slotWrites':'slotReads']+=p.count;
      p.resolve(new Uint8Array(data,5));return;
    }
    if(new Uint8Array(data)[4]!==p.op||data.byteLength!==(p.op?5:5+WIDTH)){
      p.reject(Error('Rejected RTC response'));return;
    }
    if(p.op)stats.puts++;else stats.gets++;
    p.resolve(p.op?undefined:new Uint8Array(data,5));
  };
  // Browsers may leave an RTC channel open for seconds after its
  // remote context has exited. Probe liveness using a fresh nonce.
  async function ping(){
    if(dc.readyState!=='open')return false;
    const frame=crypto.getRandomValues(new Uint8Array(HEADER)),n=++seq;
    new DataView(frame.buffer).setUint32(0,n);frame[4]=2;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{pending.delete(n);resolve(false);},2500);
      pending.set(n,{op:2,frame,timer,resolve,reject:()=>resolve(false)});
      try{dc.send(frame);}catch{pending.delete(n);clearTimeout(timer);resolve(false);}
    });
  }
  async function call(hash,bytes){
    check(dc.readyState==='open'&&pending.size<16,'RTC unavailable');
    check(/^[0-9a-f]{64}$/.test(hash)&&(!bytes||bytes.length===WIDTH),'Invalid shard');
    const op=bytes?1:0,n=++seq;
    const frame=new Uint8Array(HEADER+(bytes?.length||0));
    new DataView(frame.buffer).setUint32(0,n);frame[4]=op;
    frame.set(hash.match(/../g).map(x=>parseInt(x,16)),5);
    if(bytes)frame.set(bytes,HEADER);
    return send(n,op,frame);
  }
  async function batch(first,count,bytes){
    check(dc.readyState==='open'&&pending.size<16,'RTC unavailable');
    check(Number.isInteger(first)&&Number.isInteger(count)&&first>=1&&count>=1&&count<=16&&first+count<=49152,'Slot range');
    check(!bytes||(bytes instanceof Uint8Array&&bytes.length===count*WIDTH),'Slot length');
    const op=bytes?4:3,n=++seq,frame=new Uint8Array(10+(bytes?.length||0));
    const view=new DataView(frame.buffer);
    view.setUint32(0,n);frame[4]=op;frame[5]=count;view.setUint32(6,first);
    if(bytes)frame.set(bytes,10);
    return send(n,op,frame,count);
  }
  function send(n,op,frame,count){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(n);reject(Error('RTC reply timeout'));},5000);
      pending.set(n,{resolve,reject,timer,op,count});
      try{dc.send(frame);}catch(e){pending.delete(n);clearTimeout(timer);reject(e);}
    });
  }
  try{
    const offer=await local(pc,await pc.createOffer());
    await pc.setRemoteDescription(await signal(id,offer));
    await waitFor(dc,'open',()=>dc.readyState==='open');
    check(await ping(),'Connected peer did not answer nonce');
    return {id,sessionId:id,batch,ping,get:h=>call(h),put:(h,b)=>call(h,b),stats,
      async disconnected(){
        const observed=dc.readyState;
        check(!await ping(),'Closed session still responsive');
        stats.lossEvidence=observed==='open'?'no-nonce-reply':observed;
        stats.closed=true;rejectAll();pc.close();
      },close(){rejectAll();pc.close();}};
  }catch(e){pc.close();throw e;}
}
export async function connectPool(ids,signal,drop){
  check([7,9].includes(ids.length)&&new Set(ids).size===ids.length,'Expected seven or nine unique sessions');
  const results=await Promise.allSettled(ids.map(id=>connect(id,signal)));
  const peers=results.filter(r=>r.status==='fulfilled').map(r=>r.value);
  const close=()=>peers.forEach(p=>p.close());
  if(peers.length!==ids.length){close();throw results.find(r=>r.status==='rejected').reason;}
  async function kill(indices){
    check((await Promise.all(indices.map(i=>peers[i].ping()))).every(Boolean),'Provider unavailable before injection');
    const lost=await drop(indices);
    check(lost.length===indices.length&&lost.every((id,i)=>id===ids[indices[i]]),'Wrong browser sessions closed');
    await Promise.all(indices.map(i=>peers[i].disconnected()));
    check((await Promise.all(peers.filter(p=>!p.stats.closed).map(p=>p.ping()))).every(Boolean),'Survivor liveness failure');
    return lost;
  }
  return {peers,kill,close,stats:peers.map(p=>p.stats)};
}
