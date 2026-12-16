// Real OS processes, durable metadata votes and actual durable disk receipts.
// No single control voter, no retained receipt in the recovery client.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as q from './quorum.mjs';
import * as disk from '../genesis-storage/disk.mjs';
import {createDurableHarness} from '../genesis-storage/qemu/provider-harness.mjs';
const tmp=await mkdtemp(path.join(tmpdir(),'genesis-head-quorum-'));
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
  const id=roster[i].id,child=fork(fileURLToPath(new URL('./voter.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc'],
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
  const child=fork(fileURLToPath(new URL('./recover-client.mjs',import.meta.url)),[],{stdio:['ignore','ignore','inherit','ipc']});children.add(child);
  return new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(Error('Recovery client timed out')),10000);
    child.once('error',e=>{clearTimeout(t);reject(e);});
    child.once('message',m=>{clearTimeout(t);m.error?reject(Error(m.error)):resolve(m);});
    child.send(settings);
  });
}
const same=(a,b)=>assert.deepEqual(Buffer.from(a),Buffer.from(b));
try{
  let members=await Promise.all([0,1,2,3,4].map(start));
  assert.equal(new Set(members.map(p=>p.pid)).size,5);
  let peers=members.map(p=>p.api);
  dataHarness=await createDurableHarness('http://127.0.0.1:9876');
  const configs=dataHarness.config().providers,store=configs.map(disk.httpProvider),initialData=store.slice(0,3);
  const r0=await disk.createDisk('quorum-guest',4096*8,initialData);
  const c0=(await q.commitHead(r0,null,peers,roster)).cert;
  assert.deepEqual(q.receiptFromCertificate(await q.recoverHead(r0.id,peers,roster)),r0);
  pass('Five distinct signing processes certify a real replicated disk receipt');
  // Two immutable candidate writes from the same parent are real disk
  // generations, not arbitrary synthetic manifest hashes.
  const payloadA=Uint8Array.from({length:4096},(_,i)=>(i*31+11)&255);
  const payloadB=Uint8Array.from({length:4096},(_,i)=>(i*13+29)&255);
  const [a,b]=await Promise.all([disk.writeDisk(r0,4096,payloadA,initialData),disk.writeDisk(r0,4096,payloadB,initialData)]);
  assert.notEqual(a.manifest,b.manifest);
  const racers=await Promise.allSettled([q.collectCertificate(a,c0,peers,roster),q.collectCertificate(b,c0,peers,roster)]);
  const won=racers.flatMap(x=>x.status==='fulfilled'?[x.value]:[]);
  assert.equal(won.length,1);let c1=won[0];
  const winner=q.receiptFromCertificate(c1),loser=winner.manifest===a.manifest?b:a;
  const winningPayload=winner.manifest===a.manifest?payloadA:payloadB;
  pass('Two competing real disk versions race; exactly one obtains the majority of durable votes');
  // The certificate was collected but intentionally not published yet.
  assert.deepEqual(q.receiptFromCertificate(await q.recoverHead(r0.id,peers,roster)),r0);
  const signer=members.findIndex(p=>p.api.id===c1.votes[0].voter),oldPid=members[signer].pid;
  await stop(members[signer].child);members[signer]=await start(signer);
  assert.notEqual(members[signer].pid,oldPid);peers=members.map(p=>p.api);
  const losingProposal=await q.makeProposal(loser,c0,roster);
  await assert.rejects(peers[signer].call('vote',{proposal:losingProposal,parent:c0}));
  pass('Abrupt voter restart preserves its irreversible generation vote');
  const reconstructed=await q.recoverUnpublished(r0.id,1,peers,roster);
  assert.ok(reconstructed);c1=reconstructed.cert;
  assert.deepEqual(q.receiptFromCertificate(c1),winner);
  same(await disk.readDisk(winner,4096,4096,initialData),winningPayload);
  pass('A different client reconstructs and publishes an abandoned majority from signed durable votes');
  await assert.rejects(q.verifyCertificate({proposal:c1.proposal,votes:[c1.votes[0],c1.votes[0],c1.votes[1]]},roster),/distinct/);
  const forged=structuredClone(c1);forged.votes[0].signature=Buffer.alloc(64).toString('base64');
  await assert.rejects(q.verifyCertificate(forged,roster),/signature/);
  const tampered=structuredClone(c1);tampered.proposal.manifest=loser.manifest;
  await assert.rejects(q.verifyCertificate(tampered,roster),/signature/);
  pass('Duplicate votes, fabricated signatures and altered disk receipts cannot form a certificate');
  const payloadC=Uint8Array.from({length:4096},(_,i)=>(i*7+53)&255);
  const r2=await disk.writeDisk(winner,8192,payloadC,initialData);
  const c2=await q.collectCertificate(r2,c1,peers,roster);
  const published=await q.publishCertificate(c2,peers.slice(0,3),roster);
  assert.equal(published.persistedBy.length,3);
  // Only quorum 0,1,2 saw the publication; voters 3,4 have old head.
  for(const p of peers.slice(3))assert.equal((await p.call('head',{diskId:r0.id})).cert.proposal.generation,1);
  pass('Latest certificate is durable on a three-voter quorum; two voters intentionally remain stale');
  const deadMetadata=members.slice(0,2).map(p=>p.pid);
  await Promise.all(members.slice(0,2).map(p=>stop(p.child)));
  const killed=await dataHarness.failTwo();
  for(const p of peers.slice(0,2))await assert.rejects(p.call('head',{diskId:r0.id}));
  // Fresh process is supplied only disk ID, pinned keys and provider sockets.
  // No certificate, manifest hash, epoch counter, or original writer state.
  const recovered=await freshRecovery({diskId:r0.id,roster,voters:members.slice(2).map(p=>p.config),providers:configs,offset:8192,length:4096});
  assert.deepEqual(recovered.receipt,r2);same(recovered.data,payloadC);
  pass('Fresh process recovers latest receipt and exact data after losing two metadata and two data providers');
  await assert.rejects(q.recoverHead(r0.id,[peers[0],peers[2],peers[3]],roster),/No read quorum/);
  pass('With fewer than three reachable metadata voters, latest-head selection fails closed');
  const survivors=peers.slice(2),restored=[store[2],store[3],store[4]];
  assert.deepEqual(await disk.repairDisk(r2,[store[2]],restored),r2);
  const payloadD=Uint8Array.from({length:4096},(_,i)=>(i*19+71)&255);
  const r3=await disk.writeDisk(r2,12288,payloadD,restored);
  const recoveredHead=await q.recoverHead(r0.id,survivors,roster);
  const next=await q.commitHead(r3,recoveredHead,survivors,roster);
  assert.equal(next.persistedBy.length,3);
  assert.deepEqual(q.receiptFromCertificate(await q.recoverHead(r0.id,survivors,roster)),r3);
  for(const p of restored)same(await disk.readDisk(r3,12288,4096,[p]),payloadD);
  pass('Remaining metadata quorum and repaired storage commit and recover a fresh disk version');
  console.log('GENESIS_HEAD_QUORUM_PROOF',JSON.stringify({passed:checks.length,checks,metadataVoters:5,metadataQuorum:3,
    lostMetadataPids:deadMetadata,lostDataPids:killed.terminated,metadataVotersAfterLoss:3,dataReplicasAfterLoss:1,dataReplicasAfterRepair:3,
    finalGeneration:r3.generation,freshRecoveryBytes:recovered.data.length,physicalDevices:1,qemuIntegrated:false,fullConsensusImplemented:false},null,2));
}finally{await dataHarness?.close();await Promise.allSettled([...children].map(stop));await rm(tmp,{recursive:true,force:true});}
