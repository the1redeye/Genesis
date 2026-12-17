import {check,RATE} from './ip.mjs';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const label='genesis-tcp-v1',mtu=576;
const server=0x0a4e0001,client=0x0a4e0002;
export function validateTCP(data,fromServer){
  check(data instanceof Uint8Array&&data.length>=40&&data.length<=mtu,'Packet size');
  const ip=new DataView(data.buffer,data.byteOffset,data.length);
  check(data[0]===0x45&&ip.getUint16(2)===data.length&&(ip.getUint16(6)&0xbfff)===0&&
    data[8]>0&&data[9]===6,'IPv4 TCP only');
  check(ip.getUint32(12)===(fromServer?server:client)&&ip.getUint32(16)===(fromServer?client:server),'Private route');
  check(ip.getUint16(fromServer?20:22)===8082&&ip.getUint16(fromServer?22:20)>=1024,'Private port');
  const header=4*(data[32]>>>4);
  check(header>=20&&20+header<=data.length,'TCP length');
  // Linux also checks the TCP checksum on TUN receive.
  let total=0;
  for(let i=0;i<20;i+=2)total+=ip.getUint16(i);
  while(total>65535)total=(total&65535)+(total>>>16);
  check(total===65535,'IPv4 checksum');
}
async function until(test){
  const end=performance.now()+15000;
  while(!test()){
    check(performance.now()<end,'Pair setup timeout');
    await wait(20);
  }
}
export function pair(control){
  let pc,channel,isServer;
  const queue=[],stats={tx:0,rx:0,packets:0,rate:RATE};
  const input=new Uint8Array(control.buffer,control.byteOffset+416*4,mtu);
  const output=new Uint8Array(control.buffer,control.byteOffset+672*4,mtu);
  function fail(e){stats.error=e.message;pc.close();}
  async function pump(){
    let next=0;
    while(channel.readyState==='open'){
      if(queue.length&&!Atomics.load(control,402)){
        const pkt=queue.shift();input.set(pkt);
        Atomics.store(control,402,pkt.length);stats.rx+=pkt.length;
      }
      const size=Atomics.load(control,403);
      if(size&&performance.now()>=next&&channel.bufferedAmount<=mtu){
        check(size<=mtu,'Packet too large');
        const pkt=output.slice(0,size);
        validateTCP(pkt,isServer);
        channel.send(pkt);
        next=performance.now()+size*1000/RATE;
        stats.tx+=size;stats.packets++;
        Atomics.store(control,403,0);
      }
      await wait(5);
    }
  }
  function bind(dc){
    check(!channel&&dc.label===label,'Unexpected data channel');
    channel=dc;dc.binaryType='arraybuffer';
    dc.onmessage=event=>{
      try{
        check(queue.length<16,'Receive queue full');
        const pkt=new Uint8Array(event.data);
        validateTCP(pkt,!isServer);queue.push(pkt);
      }catch(e){fail(e);}
    };
    const run=()=>pump().catch(fail);
    if(dc.readyState==='open')run();else dc.onopen=run;
  }
  async function setup(offer){
    check(!pc&&!Atomics.load(control,400),'Already paired');
    isServer=!offer;
    stats.address=isServer?'10.78.0.1':'10.78.0.2';
    Atomics.store(control,400,isServer?1:2);
    await until(()=>Atomics.load(control,401)===1);
    pc=new RTCPeerConnection({iceServers:[]});
    if(isServer)bind(pc.createDataChannel(label,{ordered:true}));
    else{
      pc.ondatachannel=e=>bind(e.channel);
      await pc.setRemoteDescription(offer);
    }
    await pc.setLocalDescription(isServer?await pc.createOffer():await pc.createAnswer());
    await until(()=>pc.iceGatheringState==='complete');
    return pc.localDescription.toJSON();
  }
  return {setup,accept:description=>pc.setRemoteDescription(description),
    async get(nonce){
      check(!isServer&&/^[0-9a-f]{32}$/.test(nonce),'Invalid client request');
      await until(()=>channel?.readyState==='open');
      const previous=Atomics.load(control,404);
      check(previous===Atomics.load(control,405),'GET already pending');
      new Uint8Array(control.buffer,control.byteOffset+910*4,32).set(new TextEncoder().encode(nonce));
      Atomics.store(control,405,previous+1);
    },
    inspect(){
      const requests=Atomics.load(control,404);
      const bytes=new Uint8Array(control.buffer,control.byteOffset+928*4,301).slice();
      return {...stats,requests,state:channel?.readyState||'connecting',
        html:requests?new TextDecoder().decode(bytes.slice(0,bytes.indexOf(0))):''};
    }};
}
