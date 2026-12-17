import assert from 'node:assert/strict';
import {snapshotStore} from './recovery.mjs';
function fixture(){
  const peers=Array.from({length:7},(_,id)=>{
    const data=new Map();
    return {id,ping:async()=>!peers[id].down,async batch(first,n,bytes){
      if(this.down||this.transient)throw Error('Unavailable');
      if(bytes)data.set(first,bytes.slice());
      const result=data.get(first).slice();
      if(this.corrupt&&!bytes)result[0]^=1;
      return result;
    }};
  });
  return {peers,store:snapshotStore(peers)};
}
const data=crypto.getRandomValues(new Uint8Array(65536));
for(let a=0;a<5;a++)for(let b=a+1;b<5;b++){
  const {peers,store}=fixture();
  await store.append(data);
  peers[a].down=peers[b].down=true;
  assert.deepEqual(await store.read(1,16),data);
  assert.equal(store.events[0].verified,16);
  assert.deepEqual(store.events[0].lost,[a+1,b+1]);
  const rest=peers.slice(0,5).filter(p=>!p.down);
  rest[0].down=rest[1].down=true;
  assert.deepEqual(await store.read(1,16),data);
  rest[2].down=true;
  await assert.rejects(store.read(1,16),/quorum/);
}
{
  const {peers,store}=fixture();
  await store.append(data);
  peers[3].transient=true;
  await store.read(1,16);
  assert.equal(store.events.length,0);
  peers[3].transient=false;
  peers[0].down=true;
  await store.read(1,16);
  peers[1].down=true;
  assert.deepEqual(await store.read(1,16),data);
  assert.deepEqual(store.events.map(e=>e.verified),[16,16]);
}
{
  const {peers,store}=fixture();
  await store.append(data);
  peers[2].down=peers[4].down=peers[6].corrupt=true;
  await assert.rejects(store.read(1,16),/Unverified/);
  assert.equal(store.events[0].verified,0);
  await assert.rejects(store.read(1,16),/Unverified/);
}
console.log('ALL_TEN_LOSS_PAIRS_AND_REPAIR_GUARDS_PASSED');
