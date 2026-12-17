const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {controller,profile,listen}=require('./service.cjs');
(async()=>{
  let child,starts=0;
  const manager=controller(()=>{
    starts++;
    child=new EventEmitter();
    child.connected=true;
    child.send=cmd=>{assert.equal(cmd,'stop');setImmediate(()=>child.emit('close'));};
    return child;
  });
  const service=await listen(manager);
  try{
    const base=service.origin+'/v1/instances';
    const call=(method='GET',spec,id='')=>fetch(base+id,{method,headers:service.headers,body:JSON.stringify(spec)});
    assert.equal((await fetch(base)).status,401);
    assert.equal((await fetch(base,{headers:{...service.headers,Origin:'https://example.invalid'}})).status,403);
    assert.equal((await call('POST',{...profile,vcpus:2})).status,422);
    const requests=await Promise.all([call('POST',profile),call('POST',profile)]);
    assert.deepEqual(requests.map(r=>r.status).sort(),[202,409]);
    assert.equal(starts,1);
    const vm=await (await call()).json();
    assert.equal(vm.state,'BUILD');
    assert.equal((await call('DELETE',undefined,'/'+'0'.repeat(36))).status,404);
    const report={stage:'passed',heartbeat:8,kernel:'fixture',bootId:'first',replicas:3,verifiedMiB:272};
    child.emit('message',report);
    assert.equal(manager.get().state,'ACTIVE');
    child.emit('message',{...report,heartbeat:9,bootId:'second'});
    await new Promise(r=>setImmediate(r));
    assert.equal(manager.get().state,'ERROR');
    assert.equal((await manager.stop(vm.id)).state,'STOPPED');
    const second=manager.create(profile);
    assert.notEqual(second.id,vm.id);
    assert.equal((await call('DELETE',undefined,'/'+vm.id)).status,404);
    assert.equal((await call('DELETE',undefined,'/'+second.id)).status,200);
    assert.equal(manager.get().state,'STOPPED');
    console.log('GENESIS_PROVISIONING_API_PASSED');
  }finally{await service.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
