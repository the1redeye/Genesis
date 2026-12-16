/*
 * Chromium acceptance probe for the exact Genesis C driver's EM_JS mailbox.
 * This runs a real shared-memory WebAssembly module inside a persistent browser
 * Worker. It is deliberately independent of QEMU/x86 boot and does not replace
 * the actual QEMU acceptance test.
 *
 * Run after installing Playwright in genesis-qemu:
 *   node tests/genesis-browser-mailbox.cjs
 * Optional: GENESIS_CHROMIUM_EXECUTABLE=/path/to/chromium
 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {createRequire}=require('node:module');
const qemu=path.resolve(__dirname,'../genesis-qemu');
const smoke=path.join(qemu,'smoke');
const requireSmoke=createRequire(path.join(smoke,'browser-test.cjs'));
const {chromium}=requireSmoke('playwright');
const {createSocketHarness}=require(path.join(smoke,'socket-harness.cjs'));

const source=fs.readFileSync(path.join(qemu,'overlay/genesis-iso.c'),'utf8');
const start='// BEGIN_GENESIS_MAILBOX_JS',end='// END_GENESIS_MAILBOX_JS';
assert.equal(source.split(start).length,2,'Missing or ambiguous C import marker');
assert.equal(source.split(end).length,2,'Missing or ambiguous C import end');
const body=source.split(start)[1].split(end)[0];
assert.ok(body.includes('Atomics.wait')&&body.includes('BroadcastChannel'));
const nodeTest=fs.readFileSync(path.join(qemu,'overlay/test_mailbox.cjs'),'utf8');
const probeSource=nodeTest.slice(nodeTest.indexOf('function makeProbeWasm(){'),nodeTest.indexOf('\n\nconst c='));
assert.ok(probeSource.startsWith('function makeProbeWasm(){'),'Could not locate shared WASM probe');
const pages=17;
const wasm=new Function('assert','Buffer','WASM_PAGES',probeSource+'\nreturn makeProbeWasm();')(assert,Buffer,pages);
assert.ok(WebAssembly.validate(wasm));
assert.equal(fs.readFileSync(path.join(qemu,'overlay/mailbox-host.js'),'utf8'),fs.readFileSync(path.join(smoke,'mailbox-host.js'),'utf8'),'Browser and overlay mailbox hosts diverged');

const workerScript=`
const memory=new WebAssembly.Memory({initial:${pages},maximum:${pages},shared:true});
if(!crossOriginIsolated||!(memory.buffer instanceof SharedArrayBuffer))throw Error('Worker not cross-origin isolated');
const HEAPU8=new Uint8Array(memory.buffer);
const read=new Function('HEAPU8','token_ptr','offset','count','dest','timeout_ms',${JSON.stringify(body)});
const moduleInstance=new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(${JSON.stringify(Array.from(wasm))})),{env:{memory,read:(...args)=>read(HEAPU8,...args)}});
let sequence=0;
onmessage=async ({data:message})=>{
  if(message.transportMode){
    const flag=new Int32Array(new SharedArrayBuffer(4));
    let channel,waitResult,error;
    try{
      if(message.transportMode==='direct'){
        postMessage({transportRequest:true,buffer:flag.buffer});
      }else{
        channel=new BroadcastChannel(message.channel);
        if(message.transportMode==='broadcast-warm')await new Promise(r=>setTimeout(r,200));
        channel.postMessage({transportRequest:true,buffer:flag.buffer});
      }
      waitResult=Atomics.wait(flag,0,0,1500);
    }catch(e){error=String(e);}
    finally{channel?.close();}
    postMessage({transportResult:true,mode:message.transportMode,waitResult,status:Atomics.load(flag,0),error});
    return;
  }
  const {token,offset,count,dest,timeout}=message;
  try{
    HEAPU8.fill(0xa5);
    const tokenBytes=new TextEncoder().encode(token);HEAPU8.set(tokenBytes);HEAPU8[tokenBytes.length]=0;
    const before=HEAPU8.slice();
    const ret=moduleInstance.exports.read(0,offset,count,dest,timeout);
    const data=ret===0?Array.from({length:count},(_,i)=>moduleInstance.exports.byteAt(dest+i)):null;
    const unchanged=HEAPU8.every((v,i)=>v===before[i]);
    postMessage({sequence:++sequence,ret,data,unchanged,sharedMemory:memory.buffer instanceof SharedArrayBuffer,isolated:crossOriginIsolated});
  }catch(e){postMessage({error:String(e)});}
};
`;
const assets={
  '/':['text/html; charset=utf-8','<!doctype html><meta charset="utf-8"><title>Genesis mailbox probe</title><script src="/fabric.js"></script><script src="/mailbox.js"></script>'],
  '/fabric.js':['text/javascript',fs.readFileSync(path.join(smoke,'fabric-fixture.js'))],
  '/mailbox.js':['text/javascript',fs.readFileSync(path.join(smoke,'mailbox-host.js'))],
  '/socket-client.mjs':['text/javascript',fs.readFileSync(path.join(smoke,'socket-client.mjs'))],
  '/worker.js':['text/javascript',workerScript]
};
const server=http.createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cache-Control','no-store');
  const asset=assets[req.url];
  if(req.method!=='GET'||!asset){res.writeHead(404);return res.end('Not found');}
  res.setHeader('Content-Type',asset[0]);res.end(asset[1]);
});
async function main(){
  let browser,page,harness;
  const checks=[];
  const check=(ok,label)=>{assert.ok(ok,label);checks.push(label);console.log('PASS:',label);};
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const origin='http://127.0.0.1:'+server.address().port;
    harness=await createSocketHarness(origin);
    const cfg=harness.config();
    // Use Playwright's bundled browser by default. The optional system binary
    // lets environments that already ship Chromium run the same probe.
    const executablePath=process.env.GENESIS_CHROMIUM_EXECUTABLE;
    browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
    page=await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(origin,{waitUntil:'load'});
    const prepared=await page.evaluate(async settings=>{
      if(!crossOriginIsolated)throw Error('Page not cross-origin isolated');
      const {createSocketNodes,seedSocketMedia}=await import('/socket-client.mjs');
      const reads=[];
      const nodes=createSocketNodes(settings,{onRead:n=>reads.push(n.id)});
      const bytes=Uint8Array.from({length:131072},(_,i)=>(i*17+3)&255);
      bytes.set([1,67,68,48,48,49,1],32768);
      const hash=await digest(bytes);
      await seedSocketMedia(nodes[0],hash,bytes);
      const replicas=(await repairBoot(nodes,hash)).ready;
      const api=createV144ISO({
        describe:async()=>{const ready=(await isoInventory(nodes,hash)).filter(n=>n.bytes);return {ready:ready.length,size:ready[0]?.bytes||0,sha256:hash};},
        read:(_id,h,o,n)=>readBoot(nodes,h,o,n)
      });
      const media=await api.open('browser-probe');
      let mailboxCalls=0;
      const session=createGenesisISOMailbox({...media,async pread(o,n){mailboxCalls++;return media.pread(o,n);}});
      const restoreWorkerBridge=installGenesisISOWorkerBridge();
      const worker=new Worker('/worker.js');
      function invoke(offset,count,{token=session.token,dest=64,timeout=2500}={}){
        return new Promise((resolve,reject)=>{
          let timer;
          function cleanup(){clearTimeout(timer);worker.removeEventListener('message',message);worker.removeEventListener('error',error);}
          function message({data}){cleanup();data.error?reject(Error(data.error)):resolve(data);}
          function error(e){cleanup();reject(Error(e.message||'Worker error'));}
          timer=setTimeout(()=>{cleanup();reject(Error('Browser worker timeout'));},timeout+4000);
          worker.addEventListener('message',message);worker.addEventListener('error',error);
          worker.postMessage({token,offset,count,dest,timeout});
        });
      }
      async function transport(mode){
        const channelName='genesis-browser-diagnostic:'+crypto.randomUUID();
        const channel=new BroadcastChannel(channelName);
        let received=0,decodeErrors=0,timer;
        function respond(data){
          if(!data?.transportRequest)return;
          received++;
          if(!(data.buffer instanceof SharedArrayBuffer))return;
          const flag=new Int32Array(data.buffer);Atomics.store(flag,0,1);Atomics.notify(flag,0);
        }
        channel.onmessage=({data})=>respond(data);
        channel.onmessageerror=()=>decodeErrors++;
        try{return await new Promise((resolve,reject)=>{
          function cleanup(){clearTimeout(timer);worker.removeEventListener('message',listener);worker.removeEventListener('error',error);}
          function listener({data}){
            if(data?.transportRequest){respond(data);return;}
            if(!data?.transportResult)return;
            cleanup();resolve({...data,received,decodeErrors});
          }
          function error(e){cleanup();reject(Error(e.message||'Diagnostic Worker error'));}
          timer=setTimeout(()=>{cleanup();reject(Error('Transport diagnostic timed out'));},6000);
          worker.addEventListener('message',listener);worker.addEventListener('error',error);
          worker.postMessage({transportMode:mode,channel:channelName});
        });}finally{channel.close();}
      }
      window.probe={
        transport,
        async inventory(){return (await isoInventory(nodes,hash)).filter(n=>n.bytes).map(n=>n.node.id);},
        async repair(){return (await repairBoot(nodes,hash)).ready;},
        async read(offset,count,options={}){
          reads.length=0;
          const result=await invoke(offset,count,options);
          return {ret:result.ret,sequence:result.sequence,sharedMemory:result.sharedMemory,isolated:result.isolated,
            unchanged:result.unchanged,exact:result.ret===0&&result.data.length===count&&result.data.every((v,i)=>v===bytes[offset+i]),
            providers:[...new Set(reads)],mailboxCalls};
        },
        close(){worker.terminate();session.close();restoreWorkerBridge();}
      };
      return {isolated:crossOriginIsolated,replicas};
    },{token:cfg.token,providers:cfg.providers});
    check(prepared.isolated,'Actual Chromium cross-origin isolation enabled');
    check(prepared.replicas===3,'Three verified replicas seeded across real provider processes');
    const transports=await page.evaluate(async ()=>{
      const out=[];
      for(const m of ['direct','broadcast','broadcast-warm'])out.push(await window.probe.transport(m));
      return out;
    });
    console.log('GENESIS_BROWSER_TRANSPORT_DIAGNOSTICS',JSON.stringify(transports));
    check(transports[0].status===1&&transports[0].received===1,'Direct browser Worker message wakes blocked shared-memory waiter');
    const first=await page.evaluate(()=>window.probe.read(123,30000));
    console.log('GENESIS_BROWSER_FIRST_READ',JSON.stringify(first));
    check(first.ret===0&&first.exact&&first.sharedMemory&&first.isolated&&first.sequence===1&&first.mailboxCalls===1,'Actual browser Worker WebAssembly import returns exact cross-chunk bytes');
    check(first.providers.includes('provider-0'),'Initial media read travels over real HTTP to provider-0');
    const killed=await harness.failTwo();
    check(killed.terminated.length===2&&killed.terminated[0]===cfg.providers[0].pid&&killed.terminated[1]===cfg.providers[1].pid,'Two separate provider OS processes actually terminated');
    const surviving=await page.evaluate(()=>window.probe.inventory());
    check(surviving.length===1&&surviving[0]==='provider-2','Only one verified storage replica remains reachable');
    const next=await page.evaluate(()=>window.probe.read(32768,2048));
    check(next.ret===0&&next.exact&&next.sequence===2&&next.mailboxCalls===2&&next.providers.length===1&&next.providers[0]==='provider-2','Same live browser Worker and WASM instance reads exact bytes from surviving provider');
    const invalid=await page.evaluate(()=>window.probe.read(131071,2));
    check(invalid.ret===-5&&invalid.unchanged&&invalid.sequence===3,'Out-of-bounds read fails closed without changing WASM memory');
    const timeout=await page.evaluate(()=>window.probe.read(0,512,{token:'0'.repeat(32),timeout:100}));
    check(timeout.ret===-110&&timeout.unchanged&&timeout.sequence===4,'Unroutable mailbox request times out without changing WASM memory');
    const repaired=await page.evaluate(()=>window.probe.repair());
    check(repaired===3,'Restore three verified copies from surviving process');
    const last=await page.evaluate(()=>window.probe.read(32768,2048));
    check(last.ret===0&&last.exact&&last.sequence===5,'Same WASM instance continues reading after replica repair');
    const report={passed:checks.length,checks,browser:browser.version(),browserExecuted:true,wasmImportExecuted:true,actualProviderTerminations:killed.terminated.length,replicasBefore:prepared.replicas,replicasAfterLoss:surviving.length,replicasAfterRepair:repaired,qemuGuestExecuted:false,physicalDevices:1};
    console.log(JSON.stringify(report,null,2));
  }finally{
    if(page)await page.evaluate(()=>window.probe?.close()).catch(()=>{});
    await browser?.close();await harness?.close();await new Promise(resolve=>server.close(resolve));
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
