// Genesis inventory and reservation planner. Run node genesis-pool/pool.cjs.
// Trusted, single-owner, in-memory prototype. Placements reserve advertised
// quotas only. They do not move guest state or enforce OS resource limits.
'use strict';
const {randomUUID}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const keys=['vcpus','memoryMiB','diskMiB','gpuSlots','networkMbps'];
function vector(input){
  if(!input || Object.keys(input).some(k=>!keys.includes(k))) throw Error('Invalid resources');
  return Object.freeze(Object.fromEntries(keys.map(k=>{
    const n=input[k]===undefined?0:input[k];
    if(!Number.isSafeInteger(n)||n<0) throw Error('Invalid '+k);
    return [k,n];
  })));
}
function createPool({now=()=>performance.now(),ttl=15000}={}){
  if(!Number.isFinite(ttl)||ttl<=0) throw Error('Invalid TTL');
  const peers=new Map(), requests=new Map();
  function reconcile(){
    const time=now();
    for(const [id,p] of peers) if(p.until<=time) peers.delete(id);
    const free=new Map([...peers].map(([id,p])=>[id,{...p.capacity}]));
    for(const r of requests.values()){
      r.previous=r.plan;
      r.plan=[];
    }
    // Honor surviving primary assignments first, then surviving alternate
    // reservations. All primaries have priority over extra copies.
    function place(r,id){
      const f=free.get(id);
      if(!f || r.plan.some(x=>peers.get(x).domain===peers.get(id).domain)) return false;
      if(keys.some(k=>f[k]<r.size[k])) return false;
      for(const k of keys) f[k]-=r.size[k];
      r.plan.push(id);
      return true;
    }
    for(const rank of [0,1]){
      for(const r of requests.values()) if(r.plan.length===rank)
        r.previous.some(id=>place(r,id));
      for(const r of requests.values()) if(r.plan.length===rank)
        for(const id of peers.keys()) if(place(r,id)) break;
    }
    for(const r of requests.values()){
      if(r.plan.length!==r.previous.length || r.plan.some((id,i)=>id!==r.previous[i])) r.generation++;
      delete r.previous;
    }
  }
  function join(domain,capacity){
    if(typeof domain!=='string'||!domain.trim()) throw Error('Missing failure domain');
    const id=randomUUID();
    peers.set(id,{domain,capacity:vector(capacity),until:now()+ttl});
    reconcile();
    return Object.freeze({
      heartbeat(){
        reconcile();
        if(!peers.has(id)) return false;
        peers.get(id).until=now()+ttl;
        return true;
      },
      leave(){peers.delete(id);reconcile();}
    });
  }
  function reserve(input){
    const size=vector(input);
    if(!keys.some(k=>size[k])) throw Error('Empty request');
    reconcile();
    const id=randomUUID(), r={size,plan:[],generation:0};
    requests.set(id,r);
    reconcile();
    if(!r.plan.length){
      requests.delete(id);
      reconcile();
      throw Error('Insufficient capacity');
    }
    return id;
  }
  function describe(id){
    reconcile();
    const r=requests.get(id);
    if(!r) throw Error('Unknown reservation');
    return {id,resources:r.size,generation:r.generation,
      capacity:['unavailable','single','standby-reserved'][r.plan.length]};
  }
  function release(id){
    const removed=requests.delete(id);
    reconcile();
    return removed;
  }
  // The trusted launcher assigns the domain. A child cannot declare
  // itself physically independent of another process on the same host.
  async function attach(child,domain){
    const {once}=require('node:events');
    const [offer]=await once(child,'message',{signal:AbortSignal.timeout(5000)});
    if(!child.connected) throw Error('Peer disconnected');
    const session=join(domain,offer);
    function beat(msg){
      if(msg==='heartbeat'&&!session.heartbeat()) detach();
    }
    function detach(){
      child.off('message',beat);
      child.off('disconnect',detach);
      child.off('exit',detach);
      session.leave();
    }
    child.on('message',beat);
    child.once('disconnect',detach);
    child.once('exit',detach);
    return session;
  }
  return Object.freeze({join,attach,cloud:Object.freeze({reserve,describe,release})});
}
module.exports={createPool};

async function test(){
  const assert=require('node:assert/strict');
  const {fork}=require('node:child_process');
  const {once}=require('node:events');
  let clock=0;
  const {join,attach,cloud}=createPool({now:()=>clock,ttl:100});
  const profile={vcpus:1,memoryMiB:256};
  const local=join('host-a',profile);
  const id=cloud.reserve(profile);
  const status=()=>cloud.describe(id).capacity;
  assert.equal(status(),'single');
  assert.throws(()=>cloud.reserve(profile),/Insufficient/);
  assert.throws(()=>cloud.reserve({gpuSlots:1}),/Insufficient/);
  assert.throws(()=>cloud.reserve({memoryMiB:-1}),/Invalid/);
  const sibling=join('host-a',profile);
  assert.equal(status(),'single');
  sibling.leave();
  // A separate process simulates a second failure domain on this host.
  const child=fork(__filename,['--fixture'],{stdio:['ignore','inherit','inherit','ipc']});
  try{
    const remote=await attach(child,'simulated-b');
    const lost=once(child,'exit',{signal:AbortSignal.timeout(5000)});

    assert.equal(status(),'standby-reserved');
    const generation=cloud.describe(id).generation;
    assert.ok(child.kill('SIGKILL'));
    const [,signal]=await lost;
    assert.equal(signal,'SIGKILL');
    assert.equal(status(),'single');
    assert.ok(cloud.describe(id).generation>generation);
    assert.equal(remote.heartbeat(),false);
  }finally{if(child.exitCode===null&&!child.signalCode) child.kill('SIGKILL');}
  clock=60;
  const replacement=join('simulated-c',profile);
  assert.equal(status(),'standby-reserved');
  clock=100;
  assert.equal(status(),'single');
  assert.equal(local.heartbeat(),false);
  assert.equal(cloud.describe(id).id,id);
  clock=160;
  assert.equal(status(),'unavailable');
  assert.equal(replacement.heartbeat(),false);
  join('host-a',profile);
  assert.equal(status(),'single');
  assert.ok(cloud.release(id));
  assert.throws(()=>cloud.describe(id),/Unknown/);
  const full={...profile,diskMiB:10,gpuSlots:1,networkMbps:50};
  join('host-b',full);
  const a=cloud.reserve(full),b=cloud.reserve(profile);
  assert.equal(cloud.describe(a).capacity,'single');
  assert.equal(cloud.describe(b).capacity,'single');
  for(const k of keys) assert.throws(()=>cloud.reserve({[k]:1}),/Insufficient/);
  cloud.release(a);
  assert.equal(cloud.describe(b).capacity,'standby-reserved');
  console.log('GENESIS_POOL_PASSED');
}
if(require.main===module){
  if(process.argv[2]==='--fixture'&&process.send){
    process.on('disconnect',()=>process.exit(0));
    process.send({vcpus:1,memoryMiB:256});
    setInterval(()=>{if(process.connected) process.send('heartbeat');},3000);
  }else test().catch(e=>{console.error(e);process.exitCode=1;});
}
