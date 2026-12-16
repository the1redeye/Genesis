// Test adapter: each browser fetch reaches an independent loopback provider.
export function createSocketNodes(cfg,{onRead=()=>{},fetchImpl=globalThis.fetch}={}){
  if(!cfg||!Array.isArray(cfg.providers)||cfg.providers.length!==5||
     new Set(cfg.providers.map(p=>p.pid)).size!==5||typeof cfg.token!=='string')
    throw Error('Invalid socket provider configuration');
  return cfg.providers.map(p=>{
    if(!/^http:\/\/127\.0\.0\.1:\d+\/rpc$/.test(p.url)||!Number.isInteger(p.pid))throw Error('Invalid peer endpoint');
    const n={id:p.id,pid:p.pid,live:()=>true,async call(op,data){
      const r=await fetchImpl(p.url,{method:'POST',headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json'},body:JSON.stringify({op,p:data}),signal:AbortSignal.timeout(1500)});
      const value=await r.json();
      if(!r.ok)throw Error(value.error||'RPC '+r.status);
      if(value.pid!==p.pid)throw Error('Wrong provider process');
      if(op==='isoRead')onRead(n);
      return value.value;
    }};
    return n;
  });
}
export async function seedSocketMedia(node,hash,bytes){
  const token=crypto.randomUUID(),chunk=12288;
  await node.call('isoBegin',{hash,size:bytes.length,token});
  for(let offset=0;offset<bytes.length;offset+=chunk){
    const data=bytes.subarray(offset,offset+chunk);
    const next=await node.call('isoChunk',{hash,token,offset,bytes:btoa(String.fromCharCode(...data))});
    if(next!==offset+data.length)throw Error('Incorrect provider acknowledgement');
  }
  if(await node.call('isoFinish',{hash,token})!==bytes.length)throw Error('Provider ISO verification failed');
}
