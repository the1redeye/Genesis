const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createSocketHarness}=require('./socket-harness.cjs');
const fixture=fs.readFileSync(path.join(__dirname,'../overlay/test_iso_v144.cjs'),'utf8').split('async function v144SelfTest()')[0];
const {repairBoot,isoInventory,readBoot,digest}=new Function(fixture+';return {repairBoot,isoInventory,readBoot,digest};')();
(async()=>{
  const origin='http://127.0.0.1:9876';
  const h=await createSocketHarness(origin),checks=[];
  function check(ok,name){assert.ok(ok,name);checks.push(name);console.log('PASS:',name);}
  try{
    const {createSocketNodes,seedSocketMedia}=await import('./socket-client.mjs');
    const cfg=h.config();
    check(!h.authorizeControl('wrong')&&h.authorizeControl(cfg.controlToken),'loopback crash-control endpoint requires a separate capability');
    const preflight=await fetch(cfg.providers[0].url,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'}});
    check(preflight.status===204&&preflight.headers.get('access-control-allow-origin')===origin&&preflight.headers.get('access-control-allow-headers').toLowerCase().includes('authorization'),'browser preflight allowed only for the exact test origin');
    const deny=await fetch(cfg.providers[0].url,{method:'OPTIONS',headers:{Origin:'http://127.0.0.1:9877','Access-Control-Request-Method':'POST'}});
    check(deny.status===403&&!deny.headers.get('access-control-allow-origin'),'foreign origin rejected');
    const unauth=await fetch(cfg.providers[0].url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({op:'isoInfo',p:{hash:'0'.repeat(64)}})});
    check(unauth.status===403,'unauthenticated browser request denied');
    const observed=[];
    const nodes=createSocketNodes(cfg,{onRead:n=>observed.push(n.id),fetchImpl:(url,opts)=>fetch(url,{...opts,headers:{...opts.headers,Origin:origin}})});
    const data=Uint8Array.from({length:65536},(_,i)=>(i*31+7)%256),hash=await digest(data);
    await seedSocketMedia(nodes[0],hash,data);
    check((await repairBoot(nodes,hash)).ready===3,'browser socket adapter seeds and verifies three actual provider processes');
    observed.length=0;
    const first=await readBoot(nodes,hash,0,512);
    check(Buffer.from(first).equals(Buffer.from(data.slice(0,512)))&&observed.includes('provider-0'),'browser adapter reads original peer with identity check');
    const proof=await h.failTwo();
    check(proof.terminated.length===2&&proof.terminated[0]===nodes[0].pid&&proof.terminated[1]===nodes[1].pid,'actual terminated PID proof matches browser descriptors');
    check((await isoInventory(nodes,hash)).filter(x=>x.bytes).length===1,'one verified replica survives actual connection failures');
    observed.length=0;
    const next=await readBoot(nodes,hash,123,4096);
    check(Buffer.from(next).equals(Buffer.from(data.slice(123,4219)))&&observed.includes('provider-2'),'exact direct socket read from surviving provider');
    check((await repairBoot(nodes,hash)).ready===3,'browser adapter repairs real process replicas');
    const result={passed:checks.length,checks,transport:'actual loopback HTTP; browser-targeted JS adapter exercised with Node fetch and explicit Origin/CORS headers',browserExecuted:false,qemuGuestExecuted:false,physicalDevices:1};
    fs.writeFileSync(path.join(__dirname,'../overlay/validation_browser_socket_adapter.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));
  }finally{await h.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
