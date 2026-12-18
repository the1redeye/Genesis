'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {mkdtempSync,readFileSync,writeFileSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');
const {controller,runtime,profile}=require('./service.cjs');
const {createPool}=require('../../genesis-pool/pool.cjs');
async function test(){
  const dir=mkdtempSync(join(tmpdir(),'genesis-session-'));
  const identityFile=join(dir,'identity.json');
  const pool=createPool();
  const phone=pool.join('phone',{vcpus:1,memoryMiB:256});
  pool.join('desktop',{vcpus:1,memoryMiB:256});
  let launches=0,child;
  function launch(){
    launches++;
    // Independent OS process with simulated guest telemetry.
    child=spawn(process.execPath,['-e',`
      let heartbeat=0;
      setInterval(()=>process.send({stage:'passed',heartbeat:++heartbeat,bootId:String(process.pid),
        kernel:'fixture',replicas:3,verifiedMiB:272}),20);
      process.on('message',m=>{if(m==='stop')process.exit(0)});
      process.on('disconnect',()=>process.exit(0));
    `],{stdio:['ignore','ignore','inherit','ipc']});
    return child;
  }
  const source=controller(launch,false,pool.cloud);
  const host=runtime(source,{identityFile,maxInstances:1});
  const call=(s,path,options={})=>fetch(s.origin+'/v1/'+path,{headers:s.headers,...options});
  const get=async(s,path)=>{const r=await call(s,path);assert.equal(r.status,200);return r.json();};
  try{
    const first=await host.attach();
    const project=await get(first,'project');
    assert.equal((await call(first,'instances',{method:'POST',body:JSON.stringify(profile)})).status,202);
    for(let n=0;n<150&&!source.get().heartbeat;n++)await wait(20);
    const before=await get(first,'instances');
    assert.equal(before.state,'ACTIVE');
    assert.equal(before.hardware.capacity,'standby-reserved');
    await first.detach();
    phone.leave();
    const atLoss=source.get().heartbeat;
    for(let n=0;n<150&&source.get().heartbeat<atLoss+5;n++)await wait(20);
    const detached=source.get().heartbeat;
    assert.ok(detached>=atLoss+5);
    const second=await host.attach();
    assert.equal((await call(second,'project',{headers:first.headers})).status,401);
    const after=await get(second,'instances');
    assert.equal(after.state,'ACTIVE');
    assert.equal(after.hardware.capacity,'single');
    for(const k of ['bootId','id'])assert.equal(after[k],before[k]);
    assert.equal(after.hardware.id,before.hardware.id);
    assert.equal(launches,1);
    assert.deepEqual(await get(second,'project'),{...project,usedInstances:1});
    assert.equal((await call(second,'instances',{method:'POST',body:JSON.stringify(profile)})).status,403);
    await host.close();
    await assert.rejects(host.attach(),/stopped/);
    const restart=runtime(controller(launch),{identityFile,maxInstances:1});
    try{
      const next=await restart.attach();
      assert.deepEqual(await get(next,'project'),project);
      assert.equal((await call(next,'project',{headers:second.headers})).status,401);
      assert.ok(!readFileSync(identityFile,'utf8').includes(first.url.split('#')[1]));
    }finally{await restart.close();}
    writeFileSync(identityFile,'{}');
    assert.throws(()=>runtime(controller(launch),{identityFile}),/Invalid identity/);
    console.log('GENESIS_RUNTIME_PASSED', {launches,detachedHeartbeats:detached-atLoss});
  }finally{await host.close();rmSync(dir,{recursive:true,force:true});}
}
test().catch(e=>{console.error(e);process.exitCode=1;});
