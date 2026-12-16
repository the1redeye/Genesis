import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BLOCK_SIZE,createDisk,readDisk,writeDisk,repairDisk,inspectReplica,httpProvider,sha256} from './disk.mjs';

const root=await mkdtemp(path.join(tmpdir(),'genesis-durable-disk-'));
const token=randomBytes(32).toString('hex'),providerFile=fileURLToPath(new URL('./provider.mjs',import.meta.url));
const children=new Set(),proof={checks:[],terminatedPids:[],replacementPids:[],initialReplicas:0,replicasAfterLoss:0,repairedReplicas:0,physicalDevices:1,qemuIntegrated:false,consensusImplemented:false};
function pass(label){proof.checks.push(label);console.log('PASS:',label);}
async function start(i){
  const dir=path.join(root,'peer-'+i);await mkdir(dir,{recursive:true});
  const child=fork(providerFile,[],{env:{...process.env,GENESIS_DISK_DIR:dir,GENESIS_DISK_TOKEN:token},stdio:['ignore','ignore','inherit','ipc']});children.add(child);
  const msg=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Provider startup timeout')),5000);
    child.once('message',msg=>{clearTimeout(timer);resolve(msg);});
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('exit',code=>{clearTimeout(timer);reject(Error('Provider exited '+code));});
  });
  assert.equal(msg.pid,child.pid);assert.ok(Number.isInteger(msg.port));
  const url='http://127.0.0.1:'+msg.port;
  return {i,dir,child,pid:child.pid,url,api:httpProvider({id:'peer-'+i,url,token})};
}
async function stop(peer){
  if(peer.child.exitCode!==null||peer.child.signalCode!==null)return;
  const done=once(peer.child,'exit');peer.child.kill('SIGKILL');await done;
}
const equal=(a,b)=>assert.deepEqual(Buffer.from(a),Buffer.from(b));
async function verify(receipt,peers,expected){
  for(const p of peers){
    const info=await inspectReplica(receipt,p.api);
    assert.equal(info.generation,receipt.generation);assert.equal(info.manifest,receipt.manifest);
    equal(await readDisk(receipt,0,expected.length,[p.api]),expected);
  }
}
try{
  const diskSize=BLOCK_SIZE*24;
  let peers=await Promise.all([0,1,2,3,4].map(start));
  assert.equal(new Set(peers.map(p=>p.pid)).size,5);
  const active=peers.slice(0,3),apis=active.map(p=>p.api);
  pass('Five independent loopback storage processes with separate durable directories');
  const bogus=await fetch(active[0].url+'/objects/'+'a'.repeat(64));
  assert.equal(bogus.status,401);
  const wrong=await fetch(active[0].url+'/objects/'+'a'.repeat(64),{method:'PUT',headers:{Authorization:'Bearer '+token},body:new Uint8Array([1,2,3])});
  assert.equal(wrong.status,422);pass('Provider rejects unauthenticated access and incorrect object digest');
  const zero=new Uint8Array(diskSize);
  const receipt0=await createDisk('genesis-guest-disk',diskSize,apis);
  await verify(receipt0,active,zero);
  proof.initialReplicas=3;pass('Generation zero is a verified sparse zero disk on three replicas');
  const expected=zero.slice();
  const payload=Uint8Array.from({length:BLOCK_SIZE*2+79},(_,i)=>(i*31+73)%256);
  const offset=BLOCK_SIZE-21;
  const receipt1=await writeDisk(receipt0,offset,payload,apis);expected.set(payload,offset);
  await verify(receipt1,active,expected);
  equal(await readDisk(receipt0,0,diskSize,apis),zero);
  pass('Unaligned write spans multiple sectors and preserves immutable previous generation');
  const patch=Uint8Array.from({length:5300},(_,i)=>(i*3+191)%256);
  const receipt2=await writeDisk(receipt1,BLOCK_SIZE+33,patch,apis);expected.set(patch,BLOCK_SIZE+33);
  await verify(receipt2,active,expected);
  assert.equal(receipt2.generation,2);
  proof.committedBeforeLoss=receipt2;proof.bytesVerifiedBeforeLoss=diskSize*3;
  pass('Second write acknowledged only after exact readback on all three providers');
  await assert.rejects(readDisk(receipt2,diskSize-1,2,apis),/out of bounds/);
  await assert.rejects(writeDisk(receipt2,-1,new Uint8Array([1]),apis),/out of bounds/);
  await assert.rejects(writeDisk(receipt2,0,new Uint8Array([1]),[apis[0],apis[0],apis[1]]),/Duplicate/);
  pass('Out-of-range access and duplicate replica identities rejected');
  await Promise.all(active.slice(0,2).map(stop));
  proof.terminatedPids=active.slice(0,2).map(p=>p.pid);
  for(const p of active.slice(0,2)){assert.equal(p.child.signalCode,'SIGKILL');await assert.rejects(p.api.get(receipt2.manifest));}
  proof.replicasAfterLoss=1;
  equal(await readDisk(receipt2,0,diskSize,apis),expected);
  proof.bytesVerifiedAfterLoss=diskSize;
  pass('Two actual provider processes killed; last committed disk is byte-exact from sole survivor');
  // A failed partial stage may create orphan immutable objects, but it must not
  // acknowledge a new receipt or mutate the previous generation.
  await assert.rejects(writeDisk(receipt2,0,new Uint8Array([111,222]),apis),/Three verified replica writes required/);
  await assert.rejects(writeDisk(receipt2,0,new Uint8Array([111,222]),[apis[2]]),/Three distinct replicas required/);
  equal(await readDisk(receipt2,0,diskSize,[apis[2]]),expected);
  pass('Degraded write fails safely; last acknowledged generation remains unchanged');
  const replacements=peers.slice(3),restored=[peers[2],...replacements];
  proof.replacementPids=replacements.map(p=>p.pid);
  for(const p of replacements)await assert.rejects(p.api.get(receipt2.manifest));
  const receiptRepair=await repairDisk(receipt2,[apis[2]],restored.map(p=>p.api));
  assert.deepEqual(receiptRepair,receipt2);
  await verify(receiptRepair,restored,expected);
  proof.repairedReplicas=3;proof.bytesVerifiedAfterRepair=diskSize*3;
  pass('Two empty replacements rebuilt from survivor; exact same receipt and bytes on all three');
  const post=Uint8Array.from({length:5000},(_,i)=>(255-i)%256);
  const next=await writeDisk(receiptRepair,diskSize-post.length,post,restored.map(p=>p.api));
  expected.set(post,diskSize-post.length);
  assert.equal(next.generation,3);
  await verify(next,restored,expected);
  proof.committedAfterRepair=next;
  pass('New writes succeed at next generation after three-way redundancy is restored');
  // Stop and restart ALL three providers with the same on-disk directories.
  // No provider process memory or in-process cache can pass this check.
  await Promise.all(restored.map(stop));
  const restarted=await Promise.all(restored.map(p=>start(p.i)));
  assert.ok(restarted.every((p,i)=>p.pid!==restored[i].pid));
  await verify(next,restarted,expected);
  proof.restartedPids=restarted.map(p=>p.pid);proof.bytesVerifiedAfterRestart=diskSize*3;
  pass('Every replica independently retains committed bytes after abrupt process restart');
  const target=restarted[0],manifest=JSON.parse(await readFile(path.join(target.dir,next.manifest),'utf8'));
  const [block,hash]=manifest.blocks[0];
  assert.equal(await sha256(await readFile(path.join(target.dir,hash))),hash);
  await writeFile(path.join(target.dir,hash),new Uint8Array(BLOCK_SIZE).fill(191));
  await assert.rejects(readDisk(next,block*BLOCK_SIZE,BLOCK_SIZE,[target.api]),/No verified replica/);
  equal(await readDisk(next,0,diskSize,restarted.map(p=>p.api)),expected);
  pass('Corrupted bytes are rejected and verified replica fallback restores correct read');
  // Even a provider fabricating a successful response cannot fool the client.
  const liar={id:'fake-response',get:async h=>h===hash?new Uint8Array(BLOCK_SIZE).fill(192):restarted[1].api.get(h),put:async()=>{}};
  await assert.rejects(readDisk(next,block*BLOCK_SIZE,BLOCK_SIZE,[liar]),/No verified replica/);
  equal(await readDisk(next,0,diskSize,[liar,restarted[1].api]),expected);
  pass('Client independently detects a fabricated storage reply');
  proof.diskBytes=diskSize;proof.passed=true;
  console.log('GENESIS_DURABLE_DISK_PROOF',JSON.stringify(proof,null,2));
}finally{
  await Promise.allSettled([...children].map(child=>stop({child})));
  await rm(root,{recursive:true,force:true});
}
