import assert from 'node:assert/strict';
import {capacityStore} from './capacity.mjs';
const random=()=>crypto.getRandomValues(new Uint8Array(65536));
const old=random(),newer=random(),other=random();
async function fixture(){
  const peers=Array.from({length:7},(_,i)=>{
    const data=new Map();
    return {id:'p'+i,sessionId:'p'+i,async batch(first,n,bytes){
      if(this.offline)throw Error('Down');
      if(bytes)data.set(first,bytes.slice());
      if(this.drop){this.offline=true;throw Error('Lost acknowledgement');}
      const result=data.get(first).slice();
      if(!bytes&&this.corrupt)result[0]^=1;
      return result;
    },async disconnected(){assert.equal(this.offline,true);}};
  });
  const report={},store=capacityStore(peers.slice(0,5),report,{trigger:'inflight',spares:peers.slice(5),minimum:16});
  await store.write(1,old);await store.write(17,other);
  return {store,peers,state:report.capacity};
}
let tested=0;
for(let i=0;i<5;i++)for(let j=i;j<5;j++){
  const {store,peers,state}=await fixture();
  peers[i].drop=peers[j].drop=true;
  await store.write(1,newer);
  assert.equal(state.recoveredWrite.originalAcks,i===j?4:3);
  assert.deepEqual(await store.read(17,16),other);
  await store.finishRepair();
  assert.equal(state.replacedByWrite,16);
  assert.equal(state.verifiedWithSpares,16);
  for(const p of peers.slice(0,5).filter(p=>!p.offline).slice(0,2))p.offline=true;
  assert.deepEqual(await store.read(1,16),newer);
  assert.deepEqual(await store.read(17,16),other);
  tested++;
}
for(const problem of ['below quorum','bad spare','missing spare']){
  const {store,peers,state}=await fixture();
  peers[1].drop=peers[4].drop=true;
  if(problem==='below quorum')peers[3].drop=true;
  if(problem==='bad spare')peers[6].corrupt=true;
  if(problem==='missing spare')peers[5].offline=true;
  await assert.rejects(store.write(1,newer));
  assert.equal(state.fenced,true);
  assert.equal(state.recoveredWrite,undefined);
  await assert.rejects(store.read(1,16),/fenced/);
  await assert.rejects(store.write(17,other),/fenced/);
}
console.log('GENESIS_INTERRUPTED_OVERWRITE_PASSED',tested);
