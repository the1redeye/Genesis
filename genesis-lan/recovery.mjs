import {capacityStore} from '../genesis-ram/capacity.mjs';
import {encode,PAGE,WIDTH} from '../genesis-ram/pages.mjs';
const check=(ok,message)=>{if(!ok)throw Error(message);};

// Single writer during load, serialized reads thereafter. The placement
// changes only after checking replacements against the original page hashes.
export function snapshotStore(peers){
  check(peers.length===7&&new Set(peers.map(p=>p.id)).size===7,'Need seven providers');
  let placement=peers.slice(0,5),spares=peers.slice(5),pages=0,sealed=false;
  const events=[],misses=new Set();
  const slots=placement.map(({id},index)=>({id,sessionId:String(id),async batch(first,count,data){
    const p=placement[index];
    if(!p)throw Error('Inactive slot');
    try{return await p.batch(first,count,data);}
    catch(e){if(!data)misses.add(index);throw e;}
  }}));
  const store=capacityStore(slots,{});
  async function recover(first,count){
    const missing=[...misses].sort((a,b)=>a-b);
    const lost=missing.map(i=>placement[i]);
    const probes=await Promise.all(lost.map(p=>p.ping()));
    const failed=missing.filter((_,i)=>!probes[i]);
    if(!failed.length)return;
    const next=placement.slice();
    const event={first,count,lost:failed.map(i=>peers.indexOf(next[i])+1),verified:0};
    for(const i of failed)next[i]=null;
    check(next.filter(Boolean).length>=3,'Insufficient survivors');
    placement=next;
    events.push(event);
    if(spares.length<failed.length)return;
    const fresh=spares.slice(0,failed.length);
    const witness=next.findLastIndex(Boolean);
    for(let start=1;start<=pages;start+=16){
      const n=Math.min(16,pages-start+1);
      const bytes=await store.read(start,n);
      const payloads=fresh.map(()=>new Uint8Array(n*WIDTH));
      for(let k=0;k<n;k++){
        const shards=encode(bytes.subarray(k*PAGE,(k+1)*PAGE));
        failed.forEach((index,j)=>payloads[j].set(shards[index],k*WIDTH));
      }
      await Promise.all(fresh.map(async(p,j)=>{
        const echo=await p.batch(start,n,payloads[j]);
        check(echo.length===n*WIDTH&&echo.every((v,k)=>v===payloads[j][k]),'Incorrect replacement echo');
      }));
      // Include every replacement in the only available triple.
      const trial=next.map(()=>null);
      trial[witness]=next[witness];
      if(failed.length===1){
        const other=next.findIndex((p,i)=>p&&i!==witness);
        trial[other]=next[other];
      }
      failed.forEach((i,j)=>trial[i]=fresh[j]);
      placement=trial;
      try{await store.read(start,n);}finally{placement=next;}
      event.verified+=n;
    }
    failed.forEach((i,j)=>next[i]=fresh[j]);
    spares=spares.slice(failed.length);
  }
  let tail=Promise.resolve(),fault;
  function serialize(fn){
    const op=tail.then(()=>{if(fault)throw fault;return fn();});
    tail=op.catch(e=>{fault=e;});
    return op;
  }
  return {events,append:data=>serialize(async()=>{
    check(!sealed,'Snapshot sealed');
    await store.write(pages+1,data);pages+=data.length/PAGE;
  }),read:(first,count)=>serialize(async()=>{
    sealed=true;
    misses.clear();
    const result=await store.read(first,count);
    if(misses.size)await recover(first,count);
    return result;
  })};
}

export async function exerciseRecovery(peers,status){
  const store=snapshotStore(peers);
  document.body.dataset.stage='writing';
  for(let i=0;i<256;i++){
    if(i%8===0)status('Loading 16 MiB into the provider pool…',i/8);
    await store.append(crypto.getRandomValues(new Uint8Array(65536)));
  }
  status('Reading the first batch and checking provider responses…',35);
  await store.read(1,16);
  check(store.events[0]?.verified===4096,'Missing complete repair');
  for(let i=0;i<256;i++){
    if(i%8===0)status('Checking reconstructed pages…',60+i/7);
    await store.read(1+i*16,16);
  }
  check(store.events.length===2&&store.events.every(e=>e.lost.length===2),'Expected two pairs of failures');
  peers[6].close();
  let refused=false;
  try{await store.read(1,16);}catch(error){refused=error.message==='Missing RAM batch quorum';}
  check(refused,'Read must fail below quorum');
  return {linkedProviders:7,localProviders:0,events:store.events,verifiedAfterDisconnect:4096,refused,linuxGuest:false};
}
