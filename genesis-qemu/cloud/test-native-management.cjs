// Native management acceptance. This boots a real Linux guest through /v1 only.
// It does not call OpenStack, the Compute adapter, or the viewer create button.
const assert=require('node:assert/strict');
const {listen,controller,profile}=require('./service.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const manager=controller(),service=await listen(manager);
  try{
    const call=(path,method='GET',body)=>fetch(service.origin+path,{
      method,headers:service.headers,body:body?JSON.stringify(body):undefined
    });
    assert.equal((await fetch(service.origin+'/v1/instances')).status,401);
    const created=await call('/v1/instances','POST',profile);
    assert.equal(created.status,202);
    const building=await created.json();
    assert.equal(building.state,'BUILD');
    assert.equal(building.image,profile.image);
    const listed=await (await call('/v1/instances')).json();
    assert.equal(listed.id,building.id);
    assert.equal((await call('/v1/instances','POST',profile)).status,409);
    const deadline=Date.now()+2520000;
    let current=listed;
    while(current.state==='BUILD'&&Date.now()<deadline){
      await wait(1000);
      current=await (await call('/v1/instances/'+building.id)).json();
    }
    assert.equal(current.state,'ACTIVE');
    assert.equal(current.kernel,'6.12.11-tinycore64');
    assert.equal(current.verifiedMiB,272);
    assert.ok(current.heartbeat>0);
    assert.ok(current.bootId);
    const health=await call('/v1/instances/'+building.id+'/health');
    assert.equal(health.status,200);
    const reply=await health.json();
    assert.equal(reply.kernel,current.kernel);
    assert.equal(reply.port,8080);
    assert.ok(reply.pid>1);
    const network=await call('/v1/instances/'+building.id+'/network-check','POST');
    assert.equal(network.status,200);
    const route=await network.json();
    assert.equal(route.sent,8192);
    assert.equal(route.received,8192);
    const before=await (await call('/v1/instances/'+building.id)).json();
    const until=Date.now()+90000;
    while((await (await call('/v1/instances/'+building.id)).json()).heartbeat<before.heartbeat+5&&Date.now()<until){
      assert.equal((await (await call('/v1/instances/'+building.id)).json()).state,'ACTIVE');
      await wait(500);
    }
    const after=await (await call('/v1/instances/'+building.id)).json();
    assert.equal(after.bootId,before.bootId);
    assert.ok(after.heartbeat>=before.heartbeat+5);
    const stopped=await call('/v1/instances/'+building.id,'DELETE');
    assert.equal(stopped.status,200);
    assert.equal((await stopped.json()).state,'STOPPED');
    assert.equal((await call('/v1/instances/'+building.id+'/health')).status,503);
    console.log('GENESIS_NATIVE_MANAGEMENT_PASSED',JSON.stringify({
      id:building.id,bootId:after.bootId,kernel:after.kernel,verifiedMiB:after.verifiedMiB,
      heartbeatBefore:before.heartbeat,heartbeatAfter:after.heartbeat,deleted:true
    }));
  }finally{await service.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
