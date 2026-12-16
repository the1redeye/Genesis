const fs=require('node:fs'), assert=require('node:assert/strict'), {Worker}=require('node:worker_threads');
const {join}=require('node:path');
const here=__dirname;
const wasmMode=process.argv.includes('--wasm');
const WASM_PAGES=17;
// Tiny executable guest module importing the unchanged EM_JS function and a real
// WASM linear memory. This tests the import ABI, not the x86 QEMU guest itself.
function makeProbeWasm(){
  const leb=n=>{const a=[];do{let b=n&127;n>>>=7;a.push(n?b|128:b);}while(n);return a;};
  const str=s=>{const bytes=Array.from(Buffer.from(s));return [...leb(bytes.length),...bytes];};
  const section=(id,bytes)=>[id,...leb(bytes.length),...bytes];
  const type=(params)=>[0x60,params,...Array(params).fill(0x7f),1,0x7f];
  const body=ops=>[...leb(ops.length+1),0,...ops];
  const types=section(1,[2,...type(5),...type(1)]);
  const imports=section(2,[2,...str('env'),...str('read'),0,0,
    ...str('env'),...str('memory'),2,3,...leb(WASM_PAGES),...leb(WASM_PAGES)]);
  const functions=section(3,[2,0,1]);
  const exports=section(7,[2,...str('read'),0,1,...str('byteAt'),0,2]);
  const code=section(10,[2,
    ...body([0x20,0,0x20,1,0x20,2,0x20,3,0x20,4,0x10,0,0x0b]),
    ...body([0x20,0,0x2d,0,0,0x0b])]);
  const wasm=Uint8Array.from([0,97,115,109,1,0,0,0,...types,...imports,...functions,...exports,...code]);
  assert.ok(WebAssembly.validate(wasm),'probe is a valid WebAssembly module');
  return wasm;
}

const c=fs.readFileSync(join(here,'genesis-iso.c'),'utf8');
const body=c.split('// BEGIN_GENESIS_MAILBOX_JS')[1].split('// END_GENESIS_MAILBOX_JS')[0];
const createMailbox=new Function(fs.readFileSync(join(here,'mailbox-host.js'),'utf8')+';return createGenesisISOMailbox;')();
// Reuse the exact provider/repair and ISO functions from V144's runnable test.
const fixture=fs.readFileSync(join(here,'test_iso_v144.cjs'),'utf8').split('async function v144SelfTest()')[0];
const {BootCache,repairBoot,isoInventory,readBoot,digest,createV144ISO}=new Function(fixture+';return {BootCache,repairBoot,isoInventory,readBoot,digest,createV144ISO};')();
const results=[];
const check=(condition,name)=>{assert.ok(condition,name);results.push(name);};
function readInWorker(token,offset,count,{timeout=1500,dest=64,useWasm=wasmMode}={}){
  const probeWasm=useWasm?makeProbeWasm():null;
  return new Promise((resolve,reject)=>{
    const worker=new Worker(`
      const {parentPort,workerData}=require('node:worker_threads');
      const {body,token,offset,count,timeout,dest,probeWasm,WASM_PAGES}=workerData;
      const memory=probeWasm?new WebAssembly.Memory({initial:WASM_PAGES,maximum:WASM_PAGES,shared:true}):null;
      if(memory&&!(memory.buffer instanceof SharedArrayBuffer))throw Error('Expected shared WASM memory');
      const HEAPU8=(memory?new Uint8Array(memory.buffer):new Uint8Array(1048576+64)).fill(0xa5);
      const tokenBytes=new TextEncoder().encode(token);
      HEAPU8.set(tokenBytes,0);HEAPU8[tokenBytes.length]=0;
      const before=HEAPU8.slice();
      const read=new Function('HEAPU8','token_ptr','offset','count','dest','timeout_ms',body);
      const guest=probeWasm?new WebAssembly.Instance(new WebAssembly.Module(probeWasm),{
        env:{memory,read:(...args)=>read(HEAPU8,...args)}
      }):null;
      const ret=guest?guest.exports.read(0,offset,count,dest,timeout):read(HEAPU8,0,offset,count,dest,timeout);
      // Use the module's own i32.load8_u instruction to read each returned byte.
      const bytes=ret===0?(guest?Uint8Array.from({length:count},(_,i)=>guest.exports.byteAt(dest+i)):HEAPU8.slice(dest,dest+count)):null;
      parentPort.postMessage({ret,bytes,wasmExecuted:!!guest,unchanged:HEAPU8.every((x,i)=>x===before[i])});
    `,{eval:true,workerData:{body,token,offset,count,timeout,dest,probeWasm,WASM_PAGES}});
    worker.once('message',result=>{if(useWasm&&!result.wasmExecuted)reject(new Error('WASM import was bypassed'));else resolve(result);});worker.once('error',reject);
    worker.once('exit',code=>{if(code)reject(new Error('Worker exit '+code));});
  });
}
async function main(){
 const bytes=new Uint8Array(131072);for(let i=0;i<bytes.length;i++)bytes[i]=(i*17+3)&255;
 bytes.set([1,67,68,48,48,49,1],32768);
 const hash=await digest(bytes);
 const nodes=Array.from({length:5},(_,i)=>{const cache=new BootCache();cache.enable(true);return {id:'provider-'+i,up:true,cache,live(){return this.up;},call(op,p){assert.ok(this.up);return cache.handle(op,p);}};});
 await nodes[0].cache.install(hash,bytes);
 check((await repairBoot(nodes,hash)).ready===3,'V144 fabric maintains three verified media replicas');
 const api=createV144ISO({describe:async()=>{const ready=(await isoInventory(nodes,hash)).filter(n=>n.bytes);return {ready:ready.length,size:ready[0]?.bytes||0,sha256:hash};},read:(_id,h,o,n)=>readBoot(nodes,h,o,n)});
 const iso=await api.open('vm-145');
 const session=createMailbox(iso);
 const second=createMailbox({...iso,async pread(o,n){return new Uint8Array(n).fill(77);}});
 try{
   check(/^genesis-iso:\/\/[0-9a-f]{32}\/131072$/.test(session.uri),'per-machine session URI');
   let a=await readInWorker(session.token,123,30000);
   check(a.ret===0&&Buffer.from(a.bytes).equals(Buffer.from(bytes.slice(123,30123))),'actual C-import JavaScript reads Genesis media in separate worker'+(wasmMode?' via WebAssembly import and load instructions':''));
   const other=await readInWorker(second.token,123,32);
   check(other.ret===0&&other.bytes.every(x=>x===77),'distinct session tokens route to distinct media');
   nodes[0].up=false;nodes[1].up=false;
   a=await readInWorker(session.token,32768,2048);
   check(a.ret===0&&String.fromCharCode(...a.bytes.slice(1,6))==='CD001','ISO descriptor survives two provider losses');
   check((await repairBoot(nodes,hash)).ready===3,'replica rebuild from surviving provider');
   const concurrent=await Promise.all([readInWorker(session.token,100,4096),readInWorker(session.token,9000,8192)]);
   check(concurrent.every(x=>x.ret===0)&&Buffer.from(concurrent[0].bytes).equals(Buffer.from(bytes.slice(100,4196)))&&Buffer.from(concurrent[1].bytes).equals(Buffer.from(bytes.slice(9000,17192))),'concurrent worker reads complete with independent mailboxes');
   a=await readInWorker(session.token,bytes.length-1,2);
   check(a.ret===-5&&a.unchanged,'out-of-range response fails without modifying '+(wasmMode?'actual shared WASM memory':'WASM heap fixture'));
   a=await readInWorker(session.token,-1,512);
   check(a.ret===-5&&a.unchanged,'negative offset rejected at import');
   a=await readInWorker(session.token,0,512,{dest:wasmMode?WASM_PAGES*65536-64:1048576});
   check(a.ret===-5&&a.unchanged,'heap bounds checked');
   a=await readInWorker('bad token',0,512);
   check(a.ret===-5&&a.unchanged,'invalid token rejected locally');
   a=await readInWorker('0'.repeat(32),0,512,{timeout:80});
   check(a.ret===-110&&a.unchanged,'nonexistent session times out without modifying heap');
   nodes.forEach(n=>n.up=false);
   a=await readInWorker(session.token,0,512);
   check(a.ret===-5&&a.unchanged,'total provider loss fails closed');
   nodes[2].up=true;
   a=await readInWorker(session.token,0,512);
   check(a.ret===0&&Buffer.from(a.bytes).equals(Buffer.from(bytes.slice(0,512))),'same session resumes after provider returns');
   const delayed=createMailbox({...iso,async pread(){await new Promise(r=>setTimeout(r,250));return new Uint8Array(512).fill(99);}});
   try{
     a=await readInWorker(delayed.token,0,512,{timeout:50});
     check(a.ret===-110&&a.unchanged,'late reply cannot change timed-out heap');
   }finally{delayed.close();}
   second.close();
   a=await readInWorker(second.token,0,512,{timeout:80});
   check(a.ret===-110&&a.unchanged,'closed session is not silently rerouted');
 }finally{session.close();second.close();}
 const report={passed:results.length,checks:results,environment:'Node '+process.version+' real worker_threads + SharedArrayBuffer + BroadcastChannel; source-extracted QEMU EM_JS body; synthetic media and in-process Genesis providers'+(wasmMode?'; actual WebAssembly import and i32.load8_u from shared linear memory':''),wasmImportExecuted:wasmMode,wasmSharedMemoryTested:wasmMode,qemuCompiled:false,browserRuntimeTested:false,linuxBooted:false,distributedCpuRamIntegrated:false};
 fs.writeFileSync(join(here,wasmMode?'validation_wasm_import.json':'validation_v145.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1});
module.exports={readInWorker,createMailbox};
