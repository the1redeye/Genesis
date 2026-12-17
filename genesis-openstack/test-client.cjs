const {compute}=require('./compute.cjs');
const {client}=require('./client.cjs');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const http=require('node:http');
const token=randomUUID();
let record,route;
const manager={
  create(spec,name){record={...spec,id:randomUUID(),name,created:new Date().toISOString(),state:'BUILD'};return record;},
  get(){return record;},
  stop(id){assert.equal(id,record.id);record.state='STOPPED';}
};
const server=http.createServer((req,res)=>route(req,res));
server.listen(0,'127.0.0.1',async()=>{
  try{
    const origin='http://127.0.0.1:'+server.address().port;
    route=compute(manager,{},origin,token,true);
    const cli=client(origin,token);
    const vm=await cli.create();
    assert.equal(vm.id,record.id);
    assert.equal(vm.name,'genesis-ci');
    assert.equal(vm.status,'BUILD');
    record.state='ACTIVE';
    assert.equal((await cli.show(vm.id)).status,'ACTIVE');
    assert.equal((await cli.list())[0].ID,vm.id);
    await cli.remove(vm.id);
    assert.deepEqual(await cli.list(),[]);
    console.log('GENESIS_OPENSTACK_CLIENT_CONTRACT_PASSED');
  }catch(e){console.error(e.message);process.exitCode=1;}
  finally{server.close();}
});
