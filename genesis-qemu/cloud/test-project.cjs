const assert=require('node:assert/strict');
const {controller,profile,listen}=require('./service.cjs');
const {image,flavor}=require('../../genesis-openstack/compute.cjs');
const {EventEmitter}=require('node:events');
async function test(){
  let launches=0;
  function stub(){
    launches++;
    const worker=new EventEmitter();
    worker.connected=true;
    worker.send=()=>setImmediate(()=>worker.emit('close'));
    return worker;
  }
  const a=await listen(controller(stub),{maxInstances:1});
  const b=await listen(controller(stub),{maxInstances:0});
  const call=(host,path,headers=host.headers,method='GET',body)=>fetch(host.origin+path,{headers,method,body:JSON.stringify(body)});
  const nova=h=>({'X-Auth-Token':h.Authorization.slice(7)});
  const path='/v1/project',servers='/v2.1/servers',local='/v1/instances';
  const request={server:{name:'demo',imageRef:image.id,flavorRef:flavor.id}};
  try{
    const owner=await (await call(a,path)).json();
    const viewer=await (await call(a,path,a.readerHeaders)).json();
    assert.equal(viewer.projectId,owner.projectId);
    assert.notEqual(viewer.userId,owner.userId);
    assert.equal(viewer.role,'reader');
    assert.notEqual((await (await call(b,path)).json()).projectId,owner.projectId);
    assert.equal((await call(b,path,a.headers)).status,401);
    assert.equal((await call(b,servers,nova(a.headers))).status,401);
    assert.equal((await call(b,servers,nova(b.headers),'POST',request)).status,403);
    assert.equal((await call(a,local,a.readerHeaders,'POST',profile)).status,403);
    assert.equal((await call(a,servers,nova(a.readerHeaders),'POST',request)).status,403);
    assert.equal(launches,0);
    assert.equal((await call(a,servers,nova(a.headers),'POST',request)).status,202);
    const [vm]=(await (await call(a,servers,nova(a.readerHeaders))).json()).servers;
    assert.equal(vm.tenant_id,owner.projectId);
    assert.equal((await call(a,local,a.headers,'POST',profile)).status,403);
    assert.equal((await call(a,servers+'/'+vm.id,nova(a.readerHeaders),'DELETE')).status,403);
    assert.equal((await call(a,local+'/'+vm.id,a.readerHeaders,'DELETE')).status,403);
    assert.equal(launches,1);
    assert.equal((await call(a,local+'/'+vm.id,a.headers,'DELETE')).status,200);
    assert.equal((await (await call(a,path)).json()).usedInstances,0);
    console.log('GENESIS_PROJECT_PASSED');
  }finally{await Promise.all([a.close(),b.close()]);}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
