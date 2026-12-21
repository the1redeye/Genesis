// Required management acceptance must succeed when the optional Compute
// adapter is absent. This stubs the adapter away before the service loads.
const assert=require('node:assert/strict');
const Module=require('node:module');
const {EventEmitter}=require('node:events');
const load=Module._load;
Module._load=function(request,parent,isMain){
  if(String(request).includes('genesis-openstack')){
    const error=Error("Cannot find module '../../genesis-openstack/compute.cjs'");
    error.code='MODULE_NOT_FOUND';
    throw error;
  }
  return load.apply(this,arguments);
};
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
    const call=(path,method='GET',body,headers=service.headers)=>fetch(service.origin+path,{
      method,headers,body:body?JSON.stringify(body):undefined
    });
    assert.equal((await call('/v1/instances','GET',undefined,{})).status,401);
    assert.equal((await call('/v2.1/servers')).status,404);
    assert.equal((await fetch(service.origin+'/v2.1/servers',{headers:{'X-Auth-Token':service.url.split('#')[1]}})).status,404);
    const project=await (await call('/v1/project')).json();
    assert.equal(project.role,'owner');
    assert.equal((await call('/v1/instances','POST',profile)).status,202);
    assert.equal(starts,1);
    const vm=await (await call('/v1/instances')).json();
    assert.equal(vm.state,'BUILD');
    child.emit('message',{stage:'passed',heartbeat:4,kernel:'fixture',bootId:'native',replicas:3,verifiedMiB:272});
    assert.equal(manager.get().state,'ACTIVE');
    assert.equal((await call('/v1/instances/'+vm.id)).status,200);
    assert.equal((await call('/v1/instances/'+vm.id,'DELETE')).status,200);
    assert.equal(manager.get().state,'STOPPED');
    console.log('GENESIS_NATIVE_WITHOUT_ADAPTER_PASSED');
  }finally{await service.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
