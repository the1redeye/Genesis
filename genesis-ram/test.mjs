import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import http from 'node:http';
import {encode,decode,PAGE,createPager} from './pages.mjs';
import {exercise} from './exercise.mjs';
const browserMode=process.argv.includes('--browser');
let pairs=0;
for(let i=0;i<5;i++)for(let j=i+1;j<5;j++){
  const bytes=Uint8Array.from(randomBytes(PAGE));
  const parts=encode(bytes).map((data,index)=>({data,index}));
  assert.deepEqual(decode(parts.filter(x=>x.index!==i&&x.index!==j)),bytes);
  pairs++;
}
assert.equal(pairs,10);
const fake=Array.from({length:5},(_,id)=>{
  const objects=new Map();
  return {id,async put(k,v){objects.set(k,v.slice())},async get(k){return objects.get(k).slice()}};
});
const test=createPager(fake,1),payload=Uint8Array.from(randomBytes(PAGE));
await test.write(0,payload);
for(const p of fake.slice(0,2))p.get=async()=>new Uint8Array(1366);
assert.deepEqual(await test.read(0),payload);
fake[2].get=fake[0].get;
await assert.rejects(test.read(0),/Insufficient/);
assert.throws(()=>test.read(1),/bounds/);
const files=new Map(['genesis-ram/pages.mjs','genesis-ram/exercise.mjs','genesis-storage/disk.mjs'].map(f=>['/'+f,readFileSync(new URL('../'+f,import.meta.url))]));
const server=http.createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><title>RAM lab</title>');}
  if(!files.has(req.url)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type','text/javascript');res.end(files.get(req.url));
});
const children=[];
let browser;
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const done=once(child,'exit');child.kill('SIGKILL');await done;
  assert.equal(child.signalCode,'SIGKILL');
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const configs=await Promise.all(Array.from({length:7},async(_,i)=>{
    const token=randomBytes(32).toString('hex');
    const child=fork(new URL('./peer.mjs',import.meta.url),[],{env:{RAM_TOKEN:token,RAM_ORIGIN:origin}});
    children[i]=child;
    const [m]=await once(child,'message',{signal:AbortSignal.timeout(10000)});
    assert.equal(m.pid,child.pid);
    return {id:'ram-'+i,pid:m.pid,url:'http://127.0.0.1:'+m.port,token};
  }));
  assert.equal(new Set(configs.map(c=>c.pid)).size,7);
  const plan=[[0,1],[2,3],[4]];
  async function kill(indices){
    assert.deepEqual(indices,plan.shift());
    await Promise.all(indices.map(i=>stop(children[i])));
    return indices.map(i=>configs[i].pid);
  }
  let proof;
  if(browserMode){
    const {chromium}=await import('playwright');
    browser=await chromium.launch({headless:true});
    const page=await browser.newPage();
    await page.exposeFunction('losePeers',kill);
    await page.goto(origin);
    proof=await page.evaluate(async configs=>{
      const {exercise}=await import('/genesis-ram/exercise.mjs');
      return exercise(configs,window.losePeers);
    },configs);
  }else proof=await exercise(configs,kill);
  assert.equal(plan.length,0);assert.equal(proof.verifiedScans,2);
  console.log('GENESIS_RAM_PAGING_PASSED',JSON.stringify({runtime:browserMode?'Chromium':'Node',pairs,...proof}));
}finally{
  await browser?.close();await Promise.all(children.map(stop));server.close();
}
