// Actual disk receipts with recoverable multi-ballot consensus and real process loss.
// No single control voter, no retained receipt in the recovery client.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as q from './ballot.mjs';
import {proposalId} from './quorum.mjs';
import * as disk from '../genesis-storage/disk.mjs';
import {createDurableHarness} from '../genesis-storage/qemu/provider-harness.mjs';
const tmp=await mkdtemp(path.join(tmpdir(),'genesis-head-ballot-'));
const token=randomBytes(32).toString('hex'),children=new Set(),checks=[];
const pass=label=>{checks.push(label);console.log('PASS:',label);};
const roster=[];
let dataHarness;
for(let i=0;i<5;i++){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const id='voter-'+i,dir=path.join(tmp,id);
  await mkdir(dir,{mode:0o700});
  await writeFile(path.join(dir,'private.pem'),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  roster.push({id,publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64')});
}
async function start(i){
  const id=roster[i].id,child=fork(fileURLToPath(new URL('./ballot-voter.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],
    env:{...process.env,GENESIS_VOTER_DIR:path.join(tmp,id),GENESIS_VOTER_ID:id,GENESIS_VOTER_TOKEN:token,GENESIS_VOTER_ROSTER:JSON.stringify(roster)}});
  children.add(child);
  const msg=await new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(Error('Voter startup timeout')),5000);
    child.once('message',m=>{clearTimeout(t);resolve(m);});child.once('error',e=>{clearTimeout(t);reject(e);});
    child.once('exit',c=>{clearTimeout(t);reject(Error('Voter exited '+c));});
  });
  assert.equal(msg.pid,child.pid);assert.equal(msg.voter,id);
  const config={id,url:'http://127.0.0.1:'+msg.port,token};
  return {child,pid:child.pid,config,api:q.httpVoter(config)};
}
async function stop(child){
  if(child.exitCode!==null||child.signalCode!==null)return;
  const exited=once(child,'exit');child.kill('SIGKILL');await exited;
}
async function freshRecovery(settings){
  const child=fork(fileURLToPath(new URL('./ballot-recover.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc']});children.add(child);
  return new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(Error('Recovery client timed out')),10000);
    child.once('error',e=>{clearTimeout(t);reject(e);});
    child.once('message',m=>{clearTimeout(t);m.error?reject(Error(m.error)):resolve(m);});
    child.send(settings);
  });
}
const same=(a,b)=>assert.deepEqual(Buffer.from(a),Buffer.from(b));
try{
  const members=await Promise.all([0,1,2,3,4].map(start));
  assert.equal(new Set(members.map(p=>p.pid)).size,5);
  let peers=members.map(p=>p.api);
  dataHarness=await createDurableHarness('http://127.0.0.1:9876');
  const configs=dataHarness.config().providers,store=configs.map(disk.httpProvider),initialData=store.slice(0,3);
  const r0=await disk.createDisk('ballot-guest',4096*8,initialData);
  const p0=await q.makeProposal(r0,null,roster);
  const c0=(await q.choose({diskId:r0.id,generation:0,candidate:p0,peers,roster})).cert;
  assert.deepEqual(q.receipt(await q.head(r0.id,peers,roster)),r0);
  pass('Five independent acceptors choose and persist generation zero of a real disk');
  const payloadA=Uint8Array.from({length:4096},(_,i)=>(i*31+11)&255);
  const payloadB=Uint8Array.from({length:4096},(_,i)=>(i*13+29)&255);
  const [a,b]=await Promise.all([disk.writeDisk(r0,4096,payloadA,initialData),disk.writeDisk(r0,4096,payloadB,initialData)]);
  const [pa,pb]=await Promise.all([q.makeProposal(a,c0,roster),q.makeProposal(b,c0,roster)]);
  const low={round:1,proposer:'abandoned-a'},mid={round:2,proposer:'abandoned-b'};
  // Valid phase one on 0,1,2; proposer A dies before a third accept.
  const phaseA=await q.prepare(r0.id,1,low,peers.slice(0,3),roster);assert.ok(phaseA.ok);assert.equal(phaseA.accepted,null);
  const av=await Promise.all(peers.slice(0,2).map(p=>p.call('accept',{ballot:low,proposal:pa,parent:c0})));
  assert.equal(av.length,2);
  // Another phase one on 2,3,4 does not encounter A's minority; B also
  // dies after only two accepts, leaving two incompatible minority values.
  const phaseB=await q.prepare(r0.id,1,mid,peers.slice(2),roster);assert.ok(phaseB.ok);assert.equal(phaseB.accepted,null);
  const bv=await Promise.all(peers.slice(2,4).map(p=>p.call('accept',{ballot:mid,proposal:pb,parent:c0})));
  assert.equal(bv.length,2);
  assert.deepEqual(q.receipt(await q.head(r0.id,peers,roster)),r0);
  await assert.rejects(q.verifyCert({ballot:mid,proposal:pb,votes:bv},roster),/distinct quorum/);
  pass('Two valid abandoned ballots leave an unresolved 2-versus-2 split with no chosen generation');
  const old=members[2].pid;await stop(members[2].child);members[2]=await start(2);
  peers=members.map(p=>p.api);assert.notEqual(old,members[2].pid);
  await assert.rejects(peers[2].call('accept',{ballot:low,proposal:pa,parent:c0}));
  const reloaded=await peers[2].call('prepare',{diskId:r0.id,generation:1,ballot:mid});
  assert.equal(await proposalId(reloaded.accepted.proposal),await proposalId(pb));
  assert.deepEqual(reloaded.promised,mid);
  pass('SIGKILL and restart preserve both higher promise and accepted value; stale ballot cannot overwrite');
  // A fresh proposer actually offers A. It must adopt the highest accepted B.
  const decision=await q.choose({diskId:r0.id,generation:1,parent:c0,candidate:pa,peers,roster});
  const c1=decision.cert;
  assert.deepEqual(q.receipt(c1),b);assert.notEqual(q.receipt(c1).manifest,a.manifest);
  same(await disk.readDisk(b,4096,4096,initialData),payloadB);
  pass('A new higher ballot resolves the split, adopting the highest accepted real disk version rather than its own candidate');
  // Later ballots must continue to adopt B even with the original A candidate.
  const repeat=(await q.choose({diskId:r0.id,generation:1,parent:c0,candidate:pa,peers:peers.slice(0,3),roster})).cert;
  assert.deepEqual(q.receipt(repeat),b);
  await assert.rejects(peers[0].call('accept',{ballot:low,proposal:pa,parent:c0}));
  const forged={ballot:repeat.ballot,proposal:pb,votes:[...repeat.votes.slice(0,2),c1.votes.find(v=>!repeat.votes.slice(0,2).some(w=>w.voter===v.voter))]};
  await assert.rejects(q.verifyCert(forged,roster),/signatures/);
  pass('Later ballots preserve the chosen value, and signatures from different ballots cannot form a valid certificate');
  // A previous writer reaches phase-two quorum then disappears BEFORE
  // publication. Two of its three acceptors are about to be physically
  // terminated (OS processes). A fresh proposer must learn the lone
  // intersecting accepted record, not need three matching old signatures.
  const payloadC=Uint8Array.from({length:4096},(_,i)=>(i*7+53)&255);
  const r2=await disk.writeDisk(b,8192,payloadC,initialData),p2=await q.makeProposal(r2,c1,roster);
  const aborted={round:1,proposer:'abandoned-majority'};
  assert.ok((await q.prepare(r0.id,2,aborted,peers.slice(0,3),roster)).ok);
  const neverPublished=await q.accept(aborted,p2,c1,peers.slice(0,3),roster);assert.ok(neverPublished);
  assert.deepEqual(q.receipt(await q.head(r0.id,peers,roster)),b);
  const deadMetadata=members.slice(0,2).map(p=>p.pid);
  await Promise.all(members.slice(0,2).map(p=>stop(p.child)));
  const killed=await dataHarness.failTwo();
  const recovered=await freshRecovery({diskId:r0.id,roster,voters:members.slice(2).map(p=>p.config),providers:configs,offset:8192,length:4096});
  assert.equal(recovered.recoveredUnpublished,true);assert.deepEqual(recovered.receipt,r2);same(recovered.data,payloadC);
  pass('Fresh OS process recovers an unpublished chosen generation from one intersecting accepted record after two metadata and two data processes die');
  const survivors=peers.slice(2),restored=[store[2],store[3],store[4]];
  const c2=await q.head(r0.id,survivors,roster);assert.deepEqual(q.receipt(c2),r2);
  await assert.rejects(q.head(r0.id,[peers[0],peers[2],peers[3]],roster),/No read quorum/);
  await assert.rejects(q.choose({diskId:r0.id,generation:3,parent:c2,peers:[peers[0],peers[2],peers[3]],roster,maxAttempts:2}),/No stable ballot quorum/);
  await disk.repairDisk(r2,[store[2]],restored);
  const payloadD=Uint8Array.from({length:4096},(_,i)=>(i*19+71)&255);
  const r3=await disk.writeDisk(r2,12288,payloadD,restored),p3=await q.makeProposal(r3,c2,roster);
  const c3=(await q.choose({diskId:r0.id,generation:3,parent:c2,candidate:p3,peers:survivors,roster})).cert;
  assert.deepEqual(q.receipt(c3),r3);
  for(const p of restored)same(await disk.readDisk(r3,12288,4096,[p]),payloadD);
  pass('Two reachable metadata voters cannot choose a head; three survivors and repaired data replicas commit and read another generation');
  console.log('GENESIS_BALLOT_QUORUM_PROOF',JSON.stringify({passed:checks.length,checks,metadataVoters:5,quorum:3,initialSplit:[2,2,1],splitResolved:true,
    lostMetadataPids:deadMetadata,lostDataPids:killed.terminated,metadataAfterLoss:3,dataReplicasAfterLoss:1,dataReplicasAfterRepair:3,
    finalGeneration:r3.generation,freshRecoveryBytes:recovered.data.length,unpublishedChosenRecovered:true,physicalDevices:1,qemuIntegrated:false},null,2));
}finally{await dataHarness?.close();await Promise.allSettled([...children].map(stop));await rm(tmp,{recursive:true,force:true});}
