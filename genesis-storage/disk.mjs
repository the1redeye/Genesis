// Browser-compatible content-addressed sparse disk prototype.
// An explicit immutable receipt selects a generation; this is NOT a consensus
// protocol, a multi-writer disk, or a QEMU block driver.
export const BLOCK_SIZE=4096, MAX_DISK_SIZE=64*1024*1024, MAX_OBJECT_SIZE=2*1024*1024;
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const must=(ok,message)=>{if(!ok)throw Error(message);};
const hashOK=h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h);
const safe=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export async function sha256(bytes){
  must(bytes instanceof Uint8Array,'Expected bytes');
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
}
function diskIdOK(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(id);}
function geometry(size){must(safe(size,BLOCK_SIZE,MAX_DISK_SIZE)&&size%BLOCK_SIZE===0,'Invalid disk geometry');}
function range(size,offset,length){must(safe(offset,0,size)&&safe(length,0,size-offset),'Disk access out of bounds');}
function canon(m){
  return enc.encode(JSON.stringify({version:1,id:m.id,size:m.size,blockSize:BLOCK_SIZE,generation:m.generation,parent:m.parent,blocks:m.blocks}));
}
function validateManifest(m){
  must(m?.version===1&&diskIdOK(m.id)&&m.blockSize===BLOCK_SIZE,'Invalid disk manifest');
  geometry(m.size);
  must(safe(m.generation,0,Number.MAX_SAFE_INTEGER-1),'Invalid disk generation');
  must(m.generation===0?m.parent===null:hashOK(m.parent),'Invalid parent receipt');
  must(Array.isArray(m.blocks)&&m.blocks.length<=m.size/BLOCK_SIZE,'Invalid block map');
  let prev=-1;
  for(const entry of m.blocks){
    must(Array.isArray(entry)&&entry.length===2&&safe(entry[0],0,m.size/BLOCK_SIZE-1)&&entry[0]>prev&&hashOK(entry[1]),'Invalid block entry');
    prev=entry[0];
  }
  return m;
}
function checkReceipt(r){
  must(r&&diskIdOK(r.id)&&safe(r.generation,0,Number.MAX_SAFE_INTEGER-1)&&hashOK(r.manifest),'Invalid receipt');
}
function checkPeers(peers,write=false){
  must(Array.isArray(peers)&&peers.length>0&&peers.every(p=>p&&typeof p.id==='string'&&typeof p.get==='function'&&typeof p.put==='function'),'Invalid providers');
  must(new Set(peers.map(p=>p.id)).size===peers.length,'Duplicate replica identity');
  if(write)must(peers.length===3,'Three distinct replicas required to commit or repair');
}
// Every object is independently verified at the client, even if a provider
// lies about its local validation. No unverified data reaches a guest read.
async function verifiedGet(hash,peers,length){
  for(const p of peers){
    try{
      const data=await p.get(hash);
      if(!(data instanceof Uint8Array)||data.length>MAX_OBJECT_SIZE||
         (length!==undefined&&data.length!==length)||await sha256(data)!==hash)continue;
      return data;
    }catch{}
  }
  throw Error('No verified replica for '+hash);
}
async function manifestFor(receipt,peers){
  checkReceipt(receipt);checkPeers(peers);
  const bytes=await verifiedGet(receipt.manifest,peers);
  const m=validateManifest(JSON.parse(dec.decode(bytes)));
  must(m.id===receipt.id&&m.generation===receipt.generation,'Receipt identity mismatch');
  must(await sha256(canon(m))===receipt.manifest,'Non-canonical manifest');
  return m;
}
export async function describeDisk(receipt,peers){
  const m=await manifestFor(receipt,peers);
  return {id:m.id,size:m.size,blockSize:m.blockSize,generation:m.generation};
}
async function putAll(peers,hash,bytes){
  // Require each of all three providers to return the exact object on readback.
  const results=await Promise.allSettled(peers.map(async p=>{
    await p.put(hash,bytes);
    const readback=await p.get(hash);
    must(readback instanceof Uint8Array&&readback.length===bytes.length&&await sha256(readback)===hash,'Replica readback mismatch');
  }));
  must(results.every(r=>r.status==='fulfilled'),'Three verified replica writes required; no new receipt issued');
}
async function publish(m,source,target,newBlocks=new Map()){
  validateManifest(m);checkPeers(target,true);
  // Stage all content first, then the manifest. It is never necessary to
  // discover a mutable `latest` pointer on any provider.
  for(const h of new Set(m.blocks.map(([,h])=>h))){
    const bytes=newBlocks.get(h)??await verifiedGet(h,source,BLOCK_SIZE);
    must(bytes.length===BLOCK_SIZE&&await sha256(bytes)===h,'Invalid block contents');
    await putAll(target,h,bytes);
  }
  const bytes=canon(m),hash=await sha256(bytes);
  await putAll(target,hash,bytes);
  return Object.freeze({id:m.id,generation:m.generation,manifest:hash});
}
export async function createDisk(id,size,peers){
  must(diskIdOK(id),'Invalid disk id');geometry(size);checkPeers(peers,true);
  return publish({version:1,id,size,blockSize:BLOCK_SIZE,generation:0,parent:null,blocks:[]},peers,peers);
}
export async function readDisk(receipt,offset,length,peers){
  const m=await manifestFor(receipt,peers);
  range(m.size,offset,length);
  const blocks=new Map(m.blocks),out=new Uint8Array(length);
  for(let n=0;n<length;){
    const position=offset+n,i=Math.floor(position/BLOCK_SIZE),inside=position%BLOCK_SIZE,count=Math.min(length-n,BLOCK_SIZE-inside);
    const h=blocks.get(i);
    if(h)out.set((await verifiedGet(h,peers,BLOCK_SIZE)).subarray(inside,inside+count),n);
    n+=count;
  }
  return out;
}
// Single-writer contract: caller serializes writes and retains the last
// returned receipt. An unsuccessful write cannot change that receipt.
// All three replicas must be fully verified before acknowledgement.
export async function writeDisk(receipt,offset,data,peers){
  checkPeers(peers,true);must(data instanceof Uint8Array,'Expected write bytes');
  // Snapshot the caller's buffer before any asynchronous storage operation.
  data=data.slice();
  const m=await manifestFor(receipt,peers);
  range(m.size,offset,data.length);
  if(!data.length)return receipt;
  const blocks=new Map(m.blocks),newBlocks=new Map();
  for(let n=0;n<data.length;){
    const pos=offset+n,i=Math.floor(pos/BLOCK_SIZE),inside=pos%BLOCK_SIZE,count=Math.min(data.length-n,BLOCK_SIZE-inside);
    const previous=blocks.get(i);
    const block=previous?(await verifiedGet(previous,peers,BLOCK_SIZE)).slice():new Uint8Array(BLOCK_SIZE);
    block.set(data.subarray(n,n+count),inside);
    if(block.every(v=>v===0))blocks.delete(i);
    else{const h=await sha256(block);blocks.set(i,h);newBlocks.set(h,block);}
    n+=count;
  }
  return publish({...m,generation:m.generation+1,parent:receipt.manifest,blocks:[...blocks].sort((a,b)=>a[0]-b[0])},peers,peers,newBlocks);
}
export async function repairDisk(receipt,source,target){
  const m=await manifestFor(receipt,source);checkPeers(target,true);
  const repaired=await publish(m,source,target);
  must(repaired.manifest===receipt.manifest,'Repair changed committed receipt');
  return repaired;
}
export async function inspectReplica(receipt,provider){
  const m=await manifestFor(receipt,[provider]);
  for(const [,h] of m.blocks)await verifiedGet(h,[provider],BLOCK_SIZE);
  return {id:provider.id,generation:m.generation,manifest:receipt.manifest,verifiedBlocks:m.blocks.length};
}
// HTTP transport is merely one adapter. The core does not know about server
// addresses, Node, or QEMU. The test server accepts only authenticated loopback.
export function httpProvider({id,url,token}){
  must(typeof id==='string'&&typeof url==='string'&&typeof token==='string','Invalid provider endpoint');
  async function request(method,hash,body){
    must(hashOK(hash),'Invalid object hash');
    const r=await fetch(url+'/objects/'+hash,{method,body,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/octet-stream'}:{})},signal:AbortSignal.timeout(3000)});
    must(r.ok,'Storage provider '+id+' returned '+r.status);
    if(method==='GET'){
      const declared=r.headers.get('content-length'),length=Number(declared);
      must(declared!==null&&safe(length,0,MAX_OBJECT_SIZE),'Invalid response length');
      const data=new Uint8Array(length),reader=r.body?.getReader();
      if(!reader){must(length===0,'Missing response body');return data;}
      let offset=0;
      try{
        for(;;){
          const {value,done}=await reader.read();if(done)break;
          must(value.length<=length-offset,'Oversized response');
          data.set(value,offset);offset+=value.length;
        }
        must(offset===length,'Truncated response');return data;
      }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    }
  }
  return {id,get:h=>request('GET',h),put:(h,b)=>request('PUT',h,b)};
}
