// Two independently booted QEMU owners. IPC handles signalling, commands
// and assertions only. TCP traffic goes directly over a WebRTC data channel.
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function start(role){
  const child=fork(path.join(__dirname,'../smoke/browser-test.cjs'),
    ['--linux-iso','--socket-peers','--writable-disk','--loss-on-write','--managed','--pair'],
    {stdio:['ignore','inherit','inherit','ipc']});
  let sample,error,seq=0,closing=false;
  const pending=new Map();
  const done=new Promise(resolve=>child.once('close',code=>{
    if(!closing)error=Error(role+' owner exited '+code);
    for(const {reject} of pending.values())reject(Error(role+' closed'));
    resolve(code);
  }));
  child.on('message',m=>{
    if(m.type==='pair'){
      const entry=pending.get(m.key);
      if(entry){pending.delete(m.key);m.error?entry.reject(Error(m.error)):entry.resolve(m.value);}
    }else if(m.stage==='passed'){
      if(sample&&(m.bootId!==sample.bootId||m.heartbeat<=sample.heartbeat))error=Error('Guest restarted');
      if(!sample)console.log('GENESIS_PAIR_BOOT',role,m.bootId,m.heartbeat);
      sample=m;
    }
  });
  return {sample(){if(error)throw error;return sample;},
    rpc(action,arg){
      if(error)throw error;
      const key=++seq;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(key);reject(Error(role+' timed out '+action));},25000);
        pending.set(key,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});
        child.send({type:'pair',key,action,arg});
      });
    },
    async stop(){closing=true;if(child.connected)child.send('stop');return done;}
  };
}
async function until(fn,timeout){
  const end=Date.now()+timeout;
  while(!await fn()){
    if(Date.now()>end)throw Error('Deadline expired');
    await wait(300);
  }
}
(async()=>{
  // Stagger memory pressure on the single CI runner. Keep the server
  // alive and require its heartbeat to advance during client startup.
  const server=start('server'),guests=[server];
  try{
    await until(()=>server.sample(),2520000);
    const initial=server.sample().heartbeat;
    const client=start('client');guests.push(client);
    await until(()=>server.sample()&&client.sample(),2520000);
    assert.ok(server.sample().heartbeat>initial);
    const before=guests.map(g=>g.sample());
    assert.notEqual(before[0].bootId,before[1].bootId);
    const offer=await server.rpc('setup');
    const answer=await client.rpc('setup',offer);
    await server.rpc('accept',answer);
    let tag,results;
    for(const count of [1,2]){
      const nonce=randomBytes(16).toString('hex');
      await client.rpc('get',nonce);
      await until(async()=>{
        results=await Promise.all(guests.map(g=>g.rpc('inspect')));
        for(const s of results)assert.ok(!s.error,JSON.stringify(s));
        return results.every(s=>s.requests===count);
      },30000);
      const [served,received]=results;
      assert.equal(served.address,'10.78.0.1');assert.equal(received.address,'10.78.0.2');
      assert.equal(served.html,received.html);
      const match=received.html.match(/<p>([a-f0-9]{16})<\/p>$/);
      assert.ok(match);
      tag??=match[1];
      assert.equal(received.html,'<!doctype html><title>Genesis</title><h1>Linux at 10.78.0.1</h1><p>'+nonce+'</p><p>'+count+'</p><p>'+tag+'</p>');
      console.log('GENESIS_PAIR_HTTP',count,received.html);
    }
    await until(()=>guests.every((g,i)=>g.sample().heartbeat>=before[i].heartbeat+3),60000);
    await until(async()=>{
      results=await Promise.all(guests.map(g=>g.rpc('inspect')));
      return results.every((s,i)=>!s.error&&s.state==='open'&&s.tx>0&&s.tx===results[1-i].rx);
    },10000);
    console.log('GENESIS_VM_TO_VM_HTTP_PASSED',JSON.stringify(guests.map((g,i)=>({
      ...results[i],html:undefined,bootId:g.sample().bootId,before:before[i].heartbeat,after:g.sample().heartbeat}))));
  }finally{
    const codes=await Promise.all(guests.map(g=>g.stop()));
    if(codes.some(Boolean))process.exitCode=1;
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
