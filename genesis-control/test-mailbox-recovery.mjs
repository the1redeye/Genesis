// Force the worker timeout after a real quorum publication, before the
// mailbox acknowledges it. Reopen using only the chosen receipt.
import assert from 'node:assert/strict';
import {createVoters} from './voter-harness.mjs';
import {openAuthority} from './disk-authority.mjs';
import {head,receipt,httpVoter} from './ballot.mjs';
import {createDurableHarness} from '../genesis-storage/qemu/provider-harness.mjs';
import {createDisk,httpProvider} from '../genesis-storage/disk.mjs';
import {createGenesisDiskMailbox} from '../genesis-storage/qemu/disk-mailbox.mjs';
const origin='http://127.0.0.1:9876';
let voters,data,mailbox,channel;
function request(op,value=0){
  const buffer=new SharedArrayBuffer(4100),flag=new Int32Array(buffer,0,1);
  new Uint8Array(buffer,4).fill(value);
  channel.postMessage({op,offset:0,length:4096,buffer});
  return {flag,bytes:new Uint8Array(buffer,4)};
}
async function status({flag}){
  await Atomics.waitAsync(flag,0,0,5000).value;return Atomics.load(flag,0);
}
try{
  voters=await createVoters(origin);data=await createDurableHarness(origin);
  const config=voters.config(),providers=data.config().providers.slice(0,3).map(httpProvider);
  const initial=await createDisk('uncertain',8192,providers);
  const authority=await openAuthority(initial,config);
  const published=Promise.withResolvers(),release=Promise.withResolvers();
  mailbox=await createGenesisDiskMailbox({receipt:initial,providers,authority:{...authority,async commit(next){
    await authority.commit(next);published.resolve();await release.promise;
  }}});
  channel=new BroadcastChannel('genesis-disk-v146:'+mailbox.token);
  const write=request('write',73);
  await Promise.race([published.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Publication timeout')),6000).unref())]);
  assert.equal(Atomics.compareExchange(write.flag,0,0,-2),0);
  release.resolve();await mailbox.idle();
  assert.throws(()=>mailbox.receipt(),/recovery/);
  assert.equal(await status(request('read')),-1);
  assert.equal(await status(request('write',21)),-1);
  mailbox.close();channel.close();
  await assert.rejects(openAuthority(initial,config),/mismatch/);
  const chosen=receipt(await head(initial.id,config.voters.map(httpVoter),config.roster));
  assert.equal(chosen.generation,1);
  mailbox=await createGenesisDiskMailbox({receipt:chosen,providers,authority:await openAuthority(chosen,config)});
  channel=new BroadcastChannel('genesis-disk-v146:'+mailbox.token);
  const read=request('read');assert.equal(await status(read),1);assert.ok(read.bytes.every(x=>x===73));
  assert.equal(await status(request('write',88)),1);
  assert.equal((await mailbox.verifyHead()).generation,2);
  console.log('GENESIS_QUORUM_TIMEOUT_RECOVERY_PASSED');
}finally{channel?.close();mailbox?.close();await data?.close();await voters?.close();}
