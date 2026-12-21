// Trusted lab signalling exchanges only session descriptions. All shard
// traffic uses reliable ordered binary WebRTC data channels.
import {WIDTH} from '../genesis-ram/pages.mjs';
import {sha256} from '../genesis-storage/disk.mjs';
const label='genesis-shards-v1',HEADER=37,limit=128,PENDING_LIMIT=16;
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
function bindProvider(dc,stats,objects,slots){
  dc.binaryType='arraybuffer';
  let busy=0;
  dc.onmessage=async({data})=>{
    // Backpressure: refuse overflow without tearing down the channel.
    if(busy>=PENDING_LIMIT){
      if(data instanceof ArrayBuffer&&data.byteLength>=5&&dc.readyState==='open'){
        const err=new Uint8Array(data.slice(0,5));err[4]=255;try{dc.send(err);}catch{}
      }
      stats.busyRejects=(stats.busyRejects||0)+1;
      return;
    }
    busy++;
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
export async function answer(offer,prior=null){
  const pc=connection();
  const objects=prior?.objects||new Map();
  const slots=prior?.slots||new Map();
  const stats=prior?.stats||{objects:objects.size,gets:0,puts:0,slotReads:0,slotWrites:0,busyRejects:0,slots:slots.size};
  let channel;
  pc.ondatachannel=({channel:dc})=>{
    if(channel||dc.label!==label){dc.close();return;}
    channel=dc;bindProvider(dc,stats,objects,slots);
  };
  const description=await (async()=>{
    await pc.setRemoteDescription(offer);return local(pc,await pc.createAnswer());
  })();
  return {
    description,stats,objects,slots,
    retain(){return {objects,slots,stats};},
    close:()=>pc.close()
  };
}
async function connect(id,signal){
  let pc=null,dc=null,pending=new Map();
  const stats={id,gets:0,puts:0,slotReads:0,slotWrites:0,reconnects:0,outstanding:0,state:'connecting'};
  let seq=0,intentional=false,closed=false,reconnecting=false,reconnectGate=Promise.resolve(),generation=0;
  function snapshot(){
    stats.outstanding=pending.size;
    stats.state=closed?'closed':reconnecting?'reconnecting':(dc?.readyState||'missing');
    return stats;
  }
  function rejectAll(why='RTC peer closed'){
    for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error(why));}
    pending.clear();snapshot();
  }
  function attachChannel(channel,peer,gen){
    dc=channel;pc=peer;dc.binaryType='arraybuffer';
    dc.onmessage=({data})=>{
      if(!(data instanceof ArrayBuffer)||data.byteLength<5){dc.close();return;}
      const n=new DataView(data).getUint32(0),p=pending.get(n);
      if(!p)return;
      clearTimeout(p.timer);pending.delete(n);snapshot();
      if(new Uint8Array(data)[4]===255){p.reject(Error('RTC peer busy'));return;}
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
    dc.onclose=()=>{if(gen===generation)void onChannelLost();};
    dc.onerror=()=>{if(gen===generation)void onChannelLost();};
    snapshot();
  }
  async function handshake(){
    const peer=connection();
    const channel=peer.createDataChannel(label,{ordered:true});
    const gen=++generation;
    const offer=await local(peer,await peer.createOffer());
    const answer=await signal(id,offer);
    await peer.setRemoteDescription(answer);
    await waitFor(channel,'open',()=>channel.readyState==='open');
    attachChannel(channel,peer,gen);
    check(await ping(false),'Connected peer did not answer nonce');
    snapshot();
  }
  async function reassign(){
    if(stats.reconnects>=3)throw Error('RTC reconnect budget exceeded');
    reconnecting=true;snapshot();
    const replay=[...pending.values()];
    for(const p of replay)clearTimeout(p.timer);
    const previous=pc;
    // Bump generation before closing so the old channel's onclose is ignored.
    generation++;
    try{previous?.close();}catch{}
    await handshake();
    stats.reconnects++;
    reconnecting=false;snapshot();
    for(const p of replay){
      p.timer=setTimeout(()=>{pending.delete(p.n);p.reject(Error('RTC reply timeout'));snapshot();},5000);
      pending.set(p.n,p);snapshot();
      try{dc.send(p.frame);}catch(e){pending.delete(p.n);clearTimeout(p.timer);p.reject(e);}
    }
    snapshot();
  }
  async function onChannelLost(){
    snapshot();
    if(intentional||closed||reconnecting){
      if((intentional||closed)&&pending.size)rejectAll();
      return;
    }
    const gate=reconnectGate.then(async()=>{
      if(intentional||closed){if(pending.size)rejectAll();return;}
      if(dc?.readyState==='open')return;
      try{await reassign();}
      catch(e){
        reconnecting=false;
        rejectAll(e.message||'RTC peer closed');
        throw e;
      }
    });
    reconnectGate=gate.catch(()=>{});
    try{await gate;}catch{}
  }
  async function ping(reserve=true){
    // Do not await reconnectGate while handshake itself runs under that gate.
    if(!reconnecting)await reconnectGate.catch(()=>{});
    if(intentional||closed||dc?.readyState!=='open')return false;
    if(reserve&&!reconnecting)await reserveSlot();
    const frame=crypto.getRandomValues(new Uint8Array(HEADER)),n=++seq;
    new DataView(frame.buffer).setUint32(0,n);frame[4]=2;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{pending.delete(n);snapshot();resolve(false);},2500);
      pending.set(n,{op:2,frame,timer,resolve,reject:()=>resolve(false),n});
      snapshot();
      try{dc.send(frame);}catch{pending.delete(n);clearTimeout(timer);snapshot();resolve(false);}
    });
  }
  async function reserveSlot(){
    for(let i=0;i<80;i++){
      if(!reconnecting)await reconnectGate.catch(()=>{});
      if(intentional||closed)throw Error('RTC unavailable');
      if(dc?.readyState==='open'&&pending.size<PENDING_LIMIT)return;
      await new Promise(r=>setTimeout(r,25));
    }
    throw Error('RTC unavailable');
  }
  async function call(hash,bytes){
    check(/^[0-9a-f]{64}$/.test(hash)&&(!bytes||bytes.length===WIDTH),'Invalid shard');
    let last;
    for(let attempt=0;attempt<4;attempt++){
      await reserveSlot();
      const op=bytes?1:0,n=++seq;
      const frame=new Uint8Array(HEADER+(bytes?.length||0));
      new DataView(frame.buffer).setUint32(0,n);frame[4]=op;
      frame.set(hash.match(/../g).map(x=>parseInt(x,16)),5);
      if(bytes)frame.set(bytes,HEADER);
      try{return await send(n,op,frame);}
      catch(e){
        last=e;
        if(!String(e?.message||e).includes('busy'))throw e;
        await new Promise(r=>setTimeout(r,20*(attempt+1)));
      }
    }
    throw last;
  }
  async function batch(first,count,bytes){
    check(Number.isInteger(first)&&Number.isInteger(count)&&first>=1&&count>=1&&count<=16&&first+count<=49152,'Slot range');
    check(!bytes||(bytes instanceof Uint8Array&&bytes.length===count*WIDTH),'Slot length');
    let last;
    for(let attempt=0;attempt<4;attempt++){
      await reserveSlot();
      const op=bytes?4:3,n=++seq,frame=new Uint8Array(10+(bytes?.length||0));
      const view=new DataView(frame.buffer);
      view.setUint32(0,n);frame[4]=op;frame[5]=count;view.setUint32(6,first);
      if(bytes)frame.set(bytes,10);
      try{return await send(n,op,frame,count);}
      catch(e){
        last=e;
        if(!String(e?.message||e).includes('busy'))throw e;
        await new Promise(r=>setTimeout(r,20*(attempt+1)));
      }
    }
    throw last;
  }
  function send(n,op,frame,count){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(n);snapshot();reject(Error('RTC reply timeout'));},5000);
      pending.set(n,{resolve,reject,timer,op,count,frame,n});
      snapshot();
      try{dc.send(frame);}catch(e){pending.delete(n);clearTimeout(timer);snapshot();reject(e);}
    });
  }
  try{
    await handshake();
    return {id,sessionId:id,batch,ping,get:h=>call(h),put:(h,b)=>call(h,b),stats,
      connectionState:()=>snapshot(),
      // Test helper: drop the local channel without an intentional shutdown so
      // automatic reconnect and request replay can be exercised.
      dropChannel(){
        if(intentional||closed)return;
        try{pc?.close();}catch{}
        void onChannelLost();
      },
      async disconnected(){
        intentional=true;closed=true;
        const observed=dc?.readyState;
        check(!await ping(false),'Closed session still responsive');
        stats.lossEvidence=observed==='open'?'no-nonce-reply':observed;
        stats.closed=true;rejectAll();try{pc?.close();}catch{};snapshot();
      },close(){intentional=true;closed=true;rejectAll();try{pc?.close();}catch{};snapshot();}};
  }catch(e){try{pc?.close();}catch{}throw e;}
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
  return {peers,kill,close,stats:peers.map(p=>p.stats),
    connectionState:()=>peers.map(p=>p.connectionState())};
}
