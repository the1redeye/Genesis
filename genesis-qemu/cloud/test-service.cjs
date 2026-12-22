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
    let adapter=null;
    try{adapter=require('../../genesis-openstack/compute.cjs');}
    catch(error){
      if(error.code!=='MODULE_NOT_FOUND'||!String(error.message).includes('genesis-openstack/compute.cjs'))throw error;
    }
    const compute=service.origin+'/v2.1/servers';
    const headers={'X-Auth-Token':service.url.split('#')[1]};
    const create=adapter?fields=>fetch(compute,{method:'POST',headers,body:JSON.stringify({
      server:{name:'local-test',imageRef:adapter.image.id,flavorRef:adapter.flavor.id,...fields}})}):null;
    if(adapter){
      assert.equal((await fetch(compute)).status,401);
      for(const invalid of [{max_count:2},{imageRef:'unknown'},{flavorRef:'unknown'},
        {networks:[{uuid:'other'}]},{block_device_mapping_v2:[{source_type:'volume'}]},
        {user_data:'unsupported'}])assert.equal((await create(invalid)).status,400);
      assert.equal(starts,0);
    }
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
    if(adapter){
      assert.equal((await create({})).status,409);
      const shown=await (await fetch(compute+'/'+vm.id,{headers})).json();
      assert.equal(shown.server.id,vm.id);
      assert.equal(shown.server.status,'BUILD');
    }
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
    if(adapter){
      assert.equal((await fetch(compute+'/'+second.id,{headers})).status,404);
      assert.equal((await create({})).status,202);
      const third=manager.get();
      assert.equal(third.name,'local-test');
      assert.equal((await fetch(compute+'/'+third.id,{headers,method:'DELETE'})).status,204);
      assert.equal(manager.get().state,'STOPPED');
    }
    console.log('GENESIS_PROVISIONING_API_PASSED');
  }finally{await service.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

async function testFleet(){
  const {fleet}=require('./service.cjs');
  const children=[];
  let requests=0,html='';
  function slot(i){
    return controller(()=>{
      const child=children[i]=new EventEmitter();
      child.connected=true;
      child.send=m=>{
        if(m==='stop')return setImmediate(()=>child.emit('close'));
        if(m.action==='get'){
          requests++;
          html='<!doctype html><title>Genesis</title><h1>Linux at 10.78.0.1</h1><p>'+m.arg+'</p><p>'+requests+'</p><p>0123456789abcdef</p>';
        }
        const value=m.action==='inspect'?{address:'10.78.0.'+(i+1),requests,state:'open',
          html,tx:requests*100,rx:requests*100}:m.action;
        queueMicrotask(()=>child.emit('message',{type:'pair',key:m.key,value}));
      };
      return child;
    });
  }
  const manager=fleet(slot(0),slot(1));
  function boot(i){
    children[i].emit('message',{stage:'passed',heartbeat:1,kernel:'fixture',
      bootId:'boot'+i,replicas:3,verifiedMiB:272});
  }
  const a=manager.create(profile);
  assert.throws(()=>manager.add(profile),{status:409});
  boot(0);
  const b=manager.add(profile);
  boot(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(manager.snapshot().state,'CONNECTED');
  const request=manager.fetchPage();
  await assert.rejects(manager.fetchPage(),{status:429});
  assert.equal((await request).count,1);
  assert.equal((await manager.fetchPage()).count,2);
  await manager.stop(a.id);
  assert.equal(manager.get(b.id).state,'ACTIVE');
  assert.equal(manager.snapshot().proof,null);
  await assert.rejects(manager.fetchPage(),{status:409});
  assert.throws(()=>manager.create(profile),{status:409});
  await manager.stop();
  manager.create(profile);
  assert.throws(()=>manager.stop(a.id),{status:404});
  await manager.stop();
  console.log('GENESIS_FLEET_PASSED');
}
testFleet().catch(e=>{console.error(e);process.exitCode=1;});

async function testFleetQuotaConflict(){
  const {provision,listen,profile}=require('./service.cjs');
  const {EventEmitter}=require('node:events');
  const children=[];
  const manager=provision(undefined,()=>{
    const child=new EventEmitter();
    child.connected=true;
    child.send=message=>{if(message==='stop')setImmediate(()=>child.emit('close'));};
    children.push(child);
    return child;
  });
  const service=await listen(manager);
  const boot=i=>children[i].emit('message',{stage:'passed',heartbeat:1,kernel:'fixture',
    bootId:'boot'+i,replicas:3,verifiedMiB:272});
  try{
    assert.equal((await fetch(service.origin+'/v1/instances',{method:'POST',headers:service.headers,
      body:JSON.stringify(profile)})).status,202);
    boot(0);
    assert.equal((await fetch(service.origin+'/v1/fleet/client',{method:'POST',headers:service.headers})).status,202);
    boot(1);
    const duplicate=await fetch(service.origin+'/v1/fleet/client',{method:'POST',headers:service.headers});
    assert.equal(duplicate.status,409);
    assert.equal((await duplicate.json()).error,'Start a fresh active server first');
    const again=await fetch(service.origin+'/v1/instances',{method:'POST',headers:service.headers,
      body:JSON.stringify(profile)});
    assert.equal(again.status,409);
    console.log('GENESIS_FLEET_QUOTA_CONFLICT_PASSED');
  }finally{await service.close();}
  const limitedChildren=[];
  const limited=await listen(provision(undefined,()=>{
    const child=new EventEmitter();
    child.connected=true;
    child.send=message=>{if(message==='stop')setImmediate(()=>child.emit('close'));};
    limitedChildren.push(child);
    return child;
  }),{maxInstances:1});
  try{
    assert.equal((await fetch(limited.origin+'/v1/instances',{method:'POST',headers:limited.headers,
      body:JSON.stringify(profile)})).status,202);
    limitedChildren[0].emit('message',{stage:'passed',heartbeat:1,kernel:'fixture',
      bootId:'limited',replicas:3,verifiedMiB:272});
    const refused=await fetch(limited.origin+'/v1/fleet/client',{method:'POST',headers:limited.headers});
    assert.equal(refused.status,403);
    assert.equal((await refused.json()).error,'Project instance quota reached');
    assert.equal(limitedChildren.length,1);
    console.log('GENESIS_QUOTA_STILL_ENFORCED');
  }finally{await limited.close();}
}
testFleetQuotaConflict().catch(e=>{console.error(e);process.exitCode=1;});


async function testPoolAdmission(){
  const {createPool}=require('../../genesis-pool/pool.cjs');
  const {provision}=require('./service.cjs');
  const pool=createPool();
  const size={vcpus:1,memoryMiB:256};
  const host=pool.join('local',size);
  const children=[];
  let fail=true;
  const manager=provision(pool.cloud,()=>{
    if(fail)throw Error('spawn failed');
    const child=new EventEmitter();
    child.connected=true;
    child.send=()=>{};
    children.push(child);
    return child;
  });
  assert.throws(()=>manager.create(profile),/spawn failed/);
  fail=false;
  const service=await listen(manager);
  try{
    const create=()=>fetch(service.origin+'/v1/instances',{
      method:'POST',headers:service.headers,body:JSON.stringify(profile)});
    const response=await create();
    assert.equal(response.status,202);
    const vm=await response.json();
    assert.equal(vm.hardware.capacity,'single');
    assert.equal(vm.hardware.resources.memoryMiB,256);
    assert.equal(vm.hardware.resources.vcpus,1);
    children[0].emit('message',{stage:'passed',heartbeat:1,kernel:'fixture',
      bootId:'same-boot',replicas:3,verifiedMiB:272});
    const add=()=>fetch(service.origin+'/v1/fleet/client',{method:'POST',headers:service.headers});
    assert.equal((await add()).status,503);
    assert.equal(children.length,1);
    const extra=pool.join('second',size);
    assert.equal(manager.get(vm.id).hardware.capacity,'standby-reserved');
    assert.equal((await add()).status,202);
    assert.equal(children.length,2);
    assert.equal(manager.get(vm.id).hardware.capacity,'single');
    children[1].emit('error',Error('owner failed'));
    assert.throws(()=>pool.cloud.reserve(size),/Insufficient/);
    children[1].emit('close');
    assert.equal(manager.get(vm.id).hardware.capacity,'standby-reserved');
    extra.leave();
    assert.equal(manager.get(vm.id).hardware.id,vm.hardware.id);
    assert.equal(manager.get(vm.id).bootId,'same-boot');
    host.leave();
    assert.equal(manager.get(vm.id).state,'STALE');
    assert.equal(manager.get(vm.id).hardware.capacity,'unavailable');
    pool.join('local',size);
    const stopping=manager.stop(vm.id);
    assert.throws(()=>pool.cloud.reserve(size),/Insufficient/);
    children[0].emit('close');
    await stopping;
    assert.equal(manager.get(vm.id).hardware,null);
    await manager.stop();
    const check=pool.cloud.reserve(size);
    const denied=await fetch(service.origin+'/v1/instances',{method:'POST',
      headers:service.headers,body:JSON.stringify(profile)});
    assert.equal(denied.status,503);
    try{
      const {image,flavor}=require('../../genesis-openstack/compute.cjs');
      const nova=await fetch(service.origin+'/v2.1/servers',{method:'POST',
        headers:{'X-Auth-Token':service.url.split('#')[1]},
        body:JSON.stringify({server:{name:'capacity',imageRef:image.id,flavorRef:flavor.id}})});
      assert.equal(nova.status,503);
    }catch(error){
      if(error.code!=='MODULE_NOT_FOUND'||!String(error.message).includes('genesis-openstack/compute.cjs'))throw error;
    }
    assert.equal(children.length,2);
    pool.cloud.release(check);
    console.log('GENESIS_POOL_ADMISSION_PASSED');
  }finally{
    for(const child of children)child.emit('close');
    await service.close();
  }
}
testPoolAdmission().catch(e=>{console.error(e);process.exitCode=1;});

async function testLaunchSettings(){
  const {shape,cpuMemory,receipt}=await import('../smoke/hardware.mjs');
  const cp=require('node:child_process');
  const key=require.resolve('./service.cjs');
  const saved=require.cache[key],original=cp.fork;
  let worker,raw,realController;
  try{
    delete require.cache[key];
    cp.fork=(path,args,options)=>{
      assert.ok(args.includes('--managed'));
      raw=options.env.GENESIS_HARDWARE;
      worker=new EventEmitter();
      worker.send=m=>{assert.equal(m,'stop');worker.emit('close');};
      worker.connected=true;
      return worker;
    };
    realController=require('./service.cjs').controller;
  }finally{
    cp.fork=original;
    require.cache[key]=saved;
  }
  const owner=realController();
  const report={stage:'passed',bootId:'test',heartbeat:1,kernel:'test',replicas:3,verifiedMiB:272};
  const first=owner.create(profile);
  const hardware=shape(raw);
  assert.equal(first.hardware.id,hardware.id);
  const query=new URLSearchParams({managed:'1',hardware:raw});
  const args=cpuMemory(query,true);
  assert.deepEqual(args,['-m','256M','-smp','1']);
  assert.deepEqual(receipt(query,args),hardware);
  assert.throws(()=>receipt(query,[...args,'-smp','2']));
  assert.throws(()=>receipt(query,['-m','128M','-smp','1']));
  assert.throws(()=>cpuMemory(new URLSearchParams('managed=1'),true));
  assert.throws(()=>shape(JSON.stringify({...hardware,vcpus:2})));
  assert.deepEqual(cpuMemory(new URLSearchParams(),false),['-m','64M','-smp','1']);
  worker.emit('message',{...report,hardware});
  assert.equal(owner.get().state,'ACTIVE');
  await owner.stop();
  const second=owner.create(profile);
  assert.notEqual(second.hardware.id,hardware.id);
  worker.emit('message',{...report,hardware});
  assert.equal(owner.get().state,'ERROR');
  assert.equal(owner.get().hardware,null);
  console.log('GENESIS_LAUNCH_SETTINGS_PASSED');
}
testLaunchSettings().then(testPairPinning).catch(e=>{console.error(e);process.exitCode=1;});

async function testPairPinning(){
  const os=require('node:os');
  const cp=require('node:child_process');
  const key=require.resolve('./service.cjs');
  const saved=require.cache[key],original=cp.fork;
  const launches=[];
  let realController;
  try{
    delete require.cache[key];
    cp.fork=(path,args,options)=>{
      launches.push({args,options});
      const worker=new EventEmitter();
      worker.send=m=>{assert.equal(m,'stop');worker.emit('close');};
      worker.connected=true;
      return worker;
    };
    realController=require('./service.cjs').controller;
  }finally{
    cp.fork=original;
    require.cache[key]=saved;
  }
  const cores=typeof os.availableParallelism==='function'?os.availableParallelism():os.cpus().length;
  for(const slot of [0,1]){
    const owner=realController(undefined,true,undefined,slot);
    owner.create(profile);
    const launched=launches.at(-1);
    assert.ok(launched.args.includes('--pair'));
    if(process.platform==='linux'&&cores>=4){
      assert.equal(launched.options.execPath,'/usr/bin/taskset');
      assert.deepEqual(launched.options.execArgv.slice(0,2),['-c',slot?'2,3':'0,1']);
      assert.equal(launched.options.env.GENESIS_PAIR_HOST_CORES,'2');
    }else{
      assert.equal(launched.options.env.GENESIS_PAIR_HOST_CORES,undefined);
    }
    await owner.stop();
  }
  console.log('GENESIS_PAIR_PIN_SETTINGS_PASSED');
}
