const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {listen}=require('./service.cjs');
const {report}=require('./pair-diag.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const service=await listen();
  let browser;
  async function call(path='',method='GET',expected=200){
    const response=await fetch(service.origin+'/v1/fleet'+path,{method,headers:service.headers});
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data));
    return data;
  }
  async function until(test,timeout=60000){
    const end=Date.now()+timeout;
    let sampled=0;
    do{
      const fleet=await call();
      assert.ok(fleet.state!=='ERROR'&&!fleet.instances.some(vm=>vm?.state==='ERROR'),JSON.stringify(fleet));
      if(test(fleet))return fleet;
      if(Date.now()-sampled>=5000){
        report('fleet',process.pid,{guest:fleet.instances.map(vm=>vm&&{state:vm.state,heartbeat:vm.heartbeat,bootId:vm.bootId})});
        sampled=Date.now();
      }
      await wait(500);
    }while(Date.now()<end);
    report('fleet-timeout',process.pid,{full:true,frozen:true,guest:await call().catch(e=>({error:String(e)}))});
    throw Error(JSON.stringify(await call()));
  }
  async function open(){
    const viewer=await browser.newPage({viewport:{width:390,height:844}});
    await viewer.goto(service.url);
    return viewer;
  }
  try{
    browser=await chromium.launch({headless:true,args:[
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
      '--disable-hang-monitor'
    ]});
    const first=await open();
    await first.bringToFront();
    await first.click('#create');
    await until(f=>f.instances[0]?.state==='BUILD');
    await call('/client','POST',409);
    await first.close();
    const initial=(await until(f=>f.canAdd,2520000)).instances[0];
    console.log('GENESIS_PAIR_BOOT server',initial.bootId,initial.heartbeat);
    const second=await open();
    await second.bringToFront();
    await second.click('#add');
    await until(f=>f.instances[1]?.state==='BUILD');
    await second.close();
    await call('/client','POST',409);
    const before=(await until(f=>f.state==='CONNECTED',2520000)).instances;
    console.log('GENESIS_PAIR_BOOT client',before[1].bootId,before[1].heartbeat);
    assert.equal(before[0].bootId,initial.bootId);
    assert.ok(before[0].heartbeat>initial.heartbeat);
    assert.notEqual(before[0].bootId,before[1].bootId);
    assert.deepEqual(before.map(v=>v.address),['10.78.0.1','10.78.0.2']);
    const third=await open();
    await third.click('#fetch');
    await third.waitForFunction(()=>document.querySelector('#result').textContent.includes('request 1'),null,{timeout:60000});
    const one=(await call()).proof;
    assert.equal(await third.textContent('#page'),one.html);
    await third.close();
    assert.equal(browser.contexts().length,0);
    const two=await call('/fetch','POST');
    assert.equal(two.count,2);
    assert.equal(two.tag,one.tag);
    assert.notEqual(two.html,one.html);
    for(const proof of [one,two]){
      console.log('GENESIS_PAIR_HTTP',proof.count,proof.html);
      proof.peers.forEach((p,i)=>{
        assert.equal(p.address,before[i].address);
        assert.ok(p.tx>0&&p.tx===proof.peers[1-i].rx);
      });
    }
    const after=(await until(f=>f.instances.every((vm,i)=>vm.heartbeat>=before[i].heartbeat+3))).instances;
    after.forEach((vm,i)=>assert.equal(vm.bootId,before[i].bootId));
    const last=await open();
    await last.waitForFunction(()=>document.querySelector('#result').textContent.includes('request 2'));
    assert.equal(await last.textContent('#page'),two.html);
    assert.equal(await last.textContent('#id'),before[0].id);
    assert.equal(await last.textContent('#client-id'),before[1].id);
    last.once('dialog',d=>d.accept());
    await last.click('#remove');
    const stopped=await until(f=>f.instances[1].state==='STOPPED');
    assert.equal(stopped.state,'OFFLINE');
    assert.equal(stopped.proof,null);
    await call('/fetch','POST',409);
    const survivor=await until(f=>f.instances[0].heartbeat>stopped.instances[0].heartbeat);
    assert.equal(survivor.instances[0].bootId,initial.bootId);
    console.log('GENESIS_VM_TO_VM_HTTP_PASSED',JSON.stringify(after.map((vm,i)=>({
      ...two.peers[i],bootId:vm.bootId,before:before[i].heartbeat,after:vm.heartbeat}))));
  }finally{
    await browser?.close();
    await service.close();
  }
})().catch(e=>{
  try{report('pair-failure',process.pid,{full:true,frozen:true,networkError:/route|HTTP|fetch|WebRTC|Private/i.test(String(e))});}catch{}
  console.error(e);process.exitCode=1;
});
