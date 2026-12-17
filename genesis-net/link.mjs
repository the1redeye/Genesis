import {packet,validate,pacer,check,SIZE,RATE} from './ip.mjs';
const label='genesis-private-ip';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(condition,timeout=15000){
  const until=performance.now()+timeout;
  while(!condition()){
    check(performance.now()<until,'Private link timeout');
    await pause(20);
  }
}
async function describe(pc,offer){
  await pc.setLocalDescription(offer);
  await waitFor(()=>pc.iceGatheringState==='complete');
  return pc.localDescription.toJSON();
}
// The independent peer receives only SDP through the harness. Its challenge
// and reply remain inside the WebRTC data channel.
export async function responder(offer){
  const pc=new RTCPeerConnection({iceServers:[]});
  let dc,answer,error,sequence=1;
  const send=pacer();
  pc.ondatachannel=event=>{
    if(dc||event.channel.label!==label){event.channel.close();return;}
    dc=event.channel;dc.binaryType='arraybuffer';
    dc.onmessage=e=>{if(answer)error='Duplicate reply';else answer=new Uint8Array(e.data);};
  };
  await pc.setRemoteDescription(offer);
  const description=await describe(pc,await pc.createAnswer());
  return {description,async probe(){
    await waitFor(()=>dc?.readyState==='open');
    const first=sequence+1,start=performance.now(),frames=8;
    for(let i=0;i<frames;i++){
      const request=packet();
      answer=null;
      await send(dc,request);
      await waitFor(()=>answer||error,6000);
      check(!error&&validate(answer,request)===sequence+1,'Guest UDP sequence');
      sequence++;
    }
    const elapsedMs=performance.now()-start;
    check(elapsedMs>=(frames-1)*SIZE/RATE*1000-1,'Peer exceeded budget');
    return {first,last:sequence,frames,bytesEachWay:frames*SIZE,elapsedMs:Math.round(elapsedMs)};
  }};
}

export async function route(control,signal){
  const pc=new RTCPeerConnection({iceServers:[]});
  const dc=pc.createDataChannel(label,{ordered:true});
  dc.binaryType='arraybuffer';
  const data=new Uint8Array(control.buffer,control.byteOffset+1088,SIZE);
  const send=pacer();
  let busy=false,sequence=1;
  const stats={interface:'gen0',address:'10.77.0.1',peer:'10.77.0.2',udp:8081,
    bytesPerSecondEachWay:RATE,received:0,sent:0};
  dc.onmessage=async e=>{
    if(busy){stats.error='Concurrent packet';pc.close();return;}
    busy=true;
    try{
      const input=new Uint8Array(e.data);
      check(validate(input)===0,'Invalid guest request');
      check(Atomics.load(control,270)===0,'Guest slot busy');
      data.set(input);stats.received+=SIZE;
      Atomics.store(control,270,1);
      await waitFor(()=>Atomics.load(control,270)!==1,5000);
      check(Atomics.load(control,270)===2,'Guest packet error '+Atomics.load(control,270));
      const output=data.slice();
      Atomics.store(control,270,0);
      check(validate(output,input)===sequence+1,'Unexpected guest reply');
      sequence++;
      await send(dc,output);stats.sent+=SIZE;
    }catch(err){stats.error=err.message;pc.close();}
    finally{busy=false;}
  };
  try{
    const offer=await describe(pc,await pc.createOffer());
    await pc.setRemoteDescription(await signal(offer));
    await waitFor(()=>dc.readyState==='open');
    return {stats,close:()=>pc.close()};
  }catch(e){pc.close();throw e;}
}
