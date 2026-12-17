// One private /32 route. No default route or forwarding to host interfaces.
export const SIZE=512,RATE=1024;
export const guest=0x0a4d0001,peer=0x0a4d0002;
export const check=(ok,msg)=>{if(!ok)throw Error(msg);};
function sum(view,start,end,total=0){
  for(let i=start;i<end;i+=2)total+=view.getUint16(i);
  while(total>65535)total=(total&65535)+(total>>>16);
  return (~total)&65535;
}
function udp(view){return sum(view,12,SIZE,17+SIZE-20);}
export function packet(){
  const bytes=crypto.getRandomValues(new Uint8Array(SIZE)),v=new DataView(bytes.buffer);
  bytes.fill(0,0,36);
  bytes[0]=0x45;v.setUint16(2,SIZE);v.setUint16(6,0x4000);bytes[8]=64;bytes[9]=17;
  v.setUint32(12,peer);v.setUint32(16,guest);
  v.setUint16(20,40000);v.setUint16(22,8081);v.setUint16(24,SIZE-20);
  v.setUint32(28,0x474e5331);
  v.setUint16(10,sum(v,0,20));
  v.setUint16(26,udp(v)||65535);
  return bytes;
}
export function validate(bytes,request=null){
  check(bytes instanceof Uint8Array&&bytes.length===SIZE,'Frame size');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  check(bytes[0]===0x45&&v.getUint16(2)===SIZE&&(v.getUint16(6)&0xbfff)===0&&bytes[8]>0&&bytes[9]===17,'IPv4 header');
  check(v.getUint32(12)===(request?guest:peer)&&v.getUint32(16)===(request?peer:guest),'Outside private route');
  check(v.getUint16(20)===(request?8081:40000)&&v.getUint16(22)===(request?40000:8081)&&v.getUint16(24)===SIZE-20,'UDP endpoints');
  check(sum(v,0,20)===0&&v.getUint16(26)!==0&&udp(v)===0,'Bad checksum');
  check(v.getUint32(28)===(request?0x474e5231:0x474e5331),'Protocol tag');
  if(request)check(bytes.subarray(36).every((b,i)=>request[i+36]===b),'Challenge mismatch');
  return v.getUint32(32);
}
// One sender per direction. No saved credit after idle periods.
export function pacer(now=()=>performance.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms))){
  let next=0,active=false;
  return async (channel,bytes)=>{
    check(!active&&bytes.byteLength===SIZE,'Invalid or overlapping send');
    active=true;
    try{
      while(now()<next)await sleep(Math.ceil(next-now()));
      check(channel.readyState==='open'&&channel.bufferedAmount<=SIZE,'Backpressure');
      channel.send(bytes);
      next=now()+1000*SIZE/RATE;
    }finally{active=false;}
  };
}
