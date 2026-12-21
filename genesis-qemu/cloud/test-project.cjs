const assert=require('node:assert/strict');
const {controller,profile,listen}=require('./service.cjs');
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
  const path='/v1/project',local='/v1/instances';
  try{
    const owner=await (await call(a,path)).json();
    const viewer=await (await call(a,path,a.readerHeaders)).json();
    assert.equal(viewer.projectId,owner.projectId);
    assert.notEqual(viewer.userId,owner.userId);
    assert.equal(viewer.role,'reader');
    assert.notEqual((await (await call(b,path)).json()).projectId,owner.projectId);
    assert.equal((await call(b,path,a.headers)).status,401);
    assert.equal((await call(a,local,a.readerHeaders,'POST',profile)).status,403);
    assert.equal(launches,0);
    assert.equal((await call(a,local,a.headers,'POST',profile)).status,202);
    const vm=await (await call(a,local)).json();
    assert.equal((await (await call(a,local+'/'+vm.id)).json()).id,vm.id);
    assert.equal((await call(a,local,a.headers,'POST',profile)).status,403);
    assert.equal((await call(a,local+'/'+vm.id,a.readerHeaders,'DELETE')).status,403);
    assert.equal(launches,1);
    assert.equal((await call(a,local+'/'+vm.id,a.headers,'DELETE')).status,200);
    assert.equal((await (await call(a,path)).json()).usedInstances,0);
    let adapter=null;
    try{adapter=require('../../genesis-openstack/compute.cjs');}
    catch(error){
      if(error.code!=='MODULE_NOT_FOUND'||!String(error.message).includes('genesis-openstack/compute.cjs'))throw error;
    }
    if(adapter){
      const nova=h=>({'X-Auth-Token':h.Authorization.slice(7)});
      const servers='/v2.1/servers';
      const request={server:{name:'demo',imageRef:adapter.image.id,flavorRef:adapter.flavor.id}};
      assert.equal((await call(b,servers,nova(a.headers))).status,401);
      assert.equal((await call(b,servers,nova(b.headers),'POST',request)).status,403);
      assert.equal((await call(a,servers,nova(a.readerHeaders),'POST',request)).status,403);
      assert.equal(launches,1);
      assert.equal((await call(a,servers,nova(a.headers),'POST',request)).status,202);
      const [created]=(await (await call(a,servers,nova(a.readerHeaders))).json()).servers;
      assert.equal(created.tenant_id,owner.projectId);
      assert.equal((await call(a,servers+'/'+created.id,nova(a.readerHeaders),'DELETE')).status,403);
      assert.equal((await call(a,local+'/'+created.id,a.headers,'DELETE')).status,200);
    }
    console.log('GENESIS_PROJECT_PASSED');
  }finally{await Promise.all([a.close(),b.close()]);}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
