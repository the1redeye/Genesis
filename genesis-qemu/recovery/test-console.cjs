// Exercise real project admission and session replacement using a diskless native QEMU probe.
'use strict';
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
const {createPool}=require('../../genesis-pool/pool.cjs');
const {runtime,profile}=require('../cloud/service.cjs');

async function test(){
  const pool=createPool({now:()=>0});
  const phone=pool.join('phone',{vcpus:1,memoryMiB:256});
  pool.join('desktop',{vcpus:1,memoryMiB:256});
  let vm, probe, reservation, finished;
  const backend={
    get(id){
      if(id&&id!==vm?.id)throw Object.assign(Error('Unknown VM'),{status:404});
      return vm&&{...vm,hardware:reservation?pool.cloud.describe(reservation):null};
    },
    create(spec){
      assert.deepEqual(spec,profile);
      reservation=pool.cloud.reserve({vcpus:spec.vcpus,memoryMiB:spec.memoryMiB});
      vm={id:randomUUID(),state:'BUILD'};
      probe=spawn('bash',['run.sh'],{cwd:__dirname,stdio:['pipe','pipe','inherit'],
        env:{...process.env,GENESIS_SUPERVISED:'1'}});
      finished=new Promise(resolve=>probe.once('close',code=>{
        pool.cloud.release(reservation);
        reservation=null;
        vm.state=code===0?'STOPPED':'ERROR';
        resolve(code);
      }));
      return backend.get();
    },
    async stop(){probe?.stdin.end();await finished;}
  };
  const host=runtime(backend,{maxInstances:1});
  const call=(s,path,options={})=>fetch(s.origin+'/v1/'+path,{headers:s.headers,...options});
  try{
    const first=await host.attach();
    const project=await (await call(first,'project')).json();
    const start=await call(first,'instances',{method:'POST',body:JSON.stringify(profile)});
    assert.equal(start.status,202);
    const original=await start.json();
    assert.equal(original.hardware.capacity,'standby-reserved');
    let phase='active',before,result;
    for await(const line of createInterface({input:probe.stdout})){
      const event=JSON.parse(line);
      if(event.result){result=event;continue;}
      assert.equal(event.phase,phase);
      Object.assign(vm,event,{state:'ACTIVE'});
      if(phase==='active'){
        before=await (await call(first,'instances')).json();
        await first.detach();
        phone.leave();
        phase='restored';
      }else{
        const second=await host.attach();
        const after=await (await call(second,'instances')).json();
        assert.equal(after.id,original.id);
        assert.equal(after.bootId,before.bootId);
        assert.notEqual(after.pid,before.pid);
        assert.equal(after.hardware.capacity,'single');
        assert.equal(after.hardware.id,original.hardware.id);
        assert.equal((await (await call(second,'project')).json()).projectId,project.projectId);
        assert.equal((await call(second,'instances',{headers:first.headers})).status,401);
        phase='done';
      }
      probe.stdin.write('continue\n');
    }
    assert.equal(await finished,0);
    assert.equal(phase,'done');
    assert.equal(result.result,'GENESIS_LINUX_CHECKPOINT_PASSED');
    assert.equal(result.bootId,before.bootId);
    console.log(JSON.stringify({...result,console:'reattached',pool:'single'}));
  }finally{await host.close();}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
