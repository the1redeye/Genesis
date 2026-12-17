const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {listen,controller,profile}=require('./service.cjs');
const viaCLI=process.argv.includes('--openstack');
const {client}=require('../../genesis-openstack/client.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const manager=controller(),service=await listen(manager);
  const cli=viaCLI?client(service.origin,service.url.split('#')[1]):null;
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    async function open(){
      const viewer=await browser.newPage();
      await viewer.goto(service.url);
      return viewer;
    }
    async function state(viewer,expected,timeout=30000){
      await viewer.waitForFunction(s=>[s,'ERROR','OFFLINE'].includes(document.querySelector('#state').textContent),expected,{timeout});
      assert.equal(await viewer.innerText('#state'),expected,await viewer.innerText('#note'));
    }
    const first=await open();
    await state(first,'READY');
    const created=cli?await cli.create():null;
    if(!cli)await first.click('#create');
    else assert.equal(created.status,'BUILD');
    await state(first,'BUILD');
    const id=await first.innerText('#id');
    assert.equal(id,manager.get().id);
    if(cli)assert.equal(created.id,id);
    await first.close();
    const duplicate=await fetch(service.origin+'/v1/instances',{method:'POST',headers:service.headers,body:JSON.stringify(profile)});
    assert.equal(duplicate.status,409);
    const deadline=Date.now()+2520000;
    while(manager.get().state==='BUILD'&&Date.now()<deadline)await wait(1000);
    assert.equal(manager.get().state,'ACTIVE');
    if(cli){
      const active=await cli.show(id);
      assert.equal(active.id,id);assert.equal(active.name,'genesis-ci');
      assert.equal(active.status,'ACTIVE');
      assert.equal((await cli.list())[0].ID,id);
    }
    const second=await open();
    await state(second,'ACTIVE');
    assert.equal(await second.innerText('#id'),id);
    assert.equal(await second.innerText('#work'),'272 MiB');
    assert.ok(Number(await second.innerText('#beat'))>0);
    await second.close();
    assert.equal(browser.contexts().length,0);
    const before=manager.get();
    const until=Date.now()+90000;
    while(manager.get().heartbeat<before.heartbeat+5&&Date.now()<until){
      assert.equal(manager.get().state,'ACTIVE');
      await wait(500);
    }
    const after=manager.get();
    assert.equal(after.bootId,before.bootId);
    assert.ok(after.heartbeat>=before.heartbeat+5);
    const third=await open();
    await state(third,'ACTIVE');
    assert.equal(await third.innerText('#id'),id);
    const resumed=Number(await third.innerText('#beat'));
    assert.ok(resumed>=after.heartbeat);
    if(cli){
      await cli.remove(id);
      assert.deepEqual(await cli.list(),[]);
    }else{
      third.once('dialog',dialog=>dialog.accept());
      await third.click('#stop');
    }
    await state(third,'STOPPED');
    assert.equal(manager.get().state,'STOPPED');
    if(cli)console.log('GENESIS_OPENSTACK_LINUX_PASSED',JSON.stringify({id,created:created.status,active:true,deleted:true}));
    console.log('GENESIS_LINUX_PROVISIONING_PASSED',JSON.stringify({
      id,bootId:before.bootId,kernel:before.kernel,verifiedMiB:before.verifiedMiB,
      viewersWhileDetached:0,before:before.heartbeat,after:after.heartbeat,resumed,stopped:true}));
  }finally{await browser?.close();await service.close();}
})().catch(e=>{console.error(e.message.replace(/#[a-f0-9]{64}/g,'#[private]'));process.exitCode=1;});
