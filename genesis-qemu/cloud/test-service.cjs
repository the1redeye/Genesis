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
    const {image,flavor}=require('../../genesis-openstack/compute.cjs');
    const compute=service.origin+'/v2.1/servers';
    const headers={'X-Auth-Token':service.url.split('#')[1]};
    assert.equal((await fetch(compute)).status,401);
    const create=fields=>fetch(compute,{method:'POST',headers,body:JSON.stringify({
      server:{name:'local-test',imageRef:image.id,flavorRef:flavor.id,...fields}})});
    for(const invalid of [{max_count:2},{imageRef:'unknown'},{flavorRef:'unknown'},
      {networks:[{uuid:'other'}]},{block_device_mapping_v2:[{source_type:'volume'}]},
      {user_data:'unsupported'}])assert.equal((await create(invalid)).status,400);
    assert.equal(starts,0);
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
    assert.equal((await create({})).status,409);
    const shown=await (await fetch(compute+'/'+vm.id,{headers})).json();
    assert.equal(shown.server.id,vm.id);
    assert.equal(shown.server.status,'BUILD');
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
    assert.equal((await fetch(compute+'/'+second.id,{headers})).status,404);
    assert.equal((await create({})).status,202);
    const third=manager.get();
    assert.equal(third.name,'local-test');
    assert.equal((await fetch(compute+'/'+third.id,{headers,method:'DELETE'})).status,204);
    assert.equal(manager.get().state,'STOPPED');
    console.log('GENESIS_PROVISIONING_API_PASSED');
  }finally{await service.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
