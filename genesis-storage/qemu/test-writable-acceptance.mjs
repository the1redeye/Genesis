import {createVoters} from '../../genesis-control/voter-harness.mjs';
// Focused state machine regression: real provider processes and actual
// mailbox, synthetic guest serial markers. No QEMU or Linux execution implied.
import assert from 'node:assert/strict';
import {createDurableHarness} from './provider-harness.mjs';
import {prepareWritableProbe} from './writable-acceptance.mjs';
const harness=await createDurableHarness('http://127.0.0.1:9876');
let probe,channel,voters;
const pattern=(m,a)=>Uint8Array.from({length:4096},(_,i)=>(i*m+a)&255);
try{
  voters=await createVoters('http://127.0.0.1:9876');
  probe=await prepareWritableProbe({fetchImpl:async(url,opts)=>{
    if(url==='/test-durable-config')return {ok:true,json:async()=>({...harness.config(),...voters.config()})};
    if(url==='/test-durable-failure'&&harness.authorize(opts.headers['X-Genesis-Test-Control']))return {ok:true,json:async()=>({...await harness.failTwo(),lostVoters:await voters.failTwo()})};
    throw Error('Unexpected fetch');
  }});
  const token=probe.uri.split('/')[2];channel=new BroadcastChannel('genesis-disk-v146:'+token);
  async function io(op,offset,length,data){
    const buffer=new SharedArrayBuffer(4+length),flag=new Int32Array(buffer,0,1);
    if(data)new Uint8Array(buffer,4).set(data);
    channel.postMessage({op,offset,length,buffer});
    const waiting=Atomics.waitAsync(flag,0,0,4000);if(waiting.async)await waiting.value;
    assert.equal(Atomics.load(flag,0),1,'Mailbox did not acknowledge '+op);
    return new Uint8Array(buffer,4).slice();
  }
  const first=pattern(31,73),second=pattern(17,91),gate=pattern(7,33);
  const serial=(n,done=false)=>'GENESIS_DISK_DEVICE_OK major=8 minor=0\nGENESIS_DISK_FIRST_WRITE_OK\n'+Array.from({length:n},(_,i)=>'GENESIS_DISK_FIRST_READ_OK sequence='+(i+1)+'\n').join('')+(done?'GENESIS_DISK_SECOND_WRITE_OK\n':'');
  assert.equal(await probe.advance('',0),false);
  await io('write',65536,4096,first);await io('flush',0,0);
  assert.deepEqual(await io('read',65536,4096),first);
  assert.equal(await probe.advance(serial(3),3),false);
  assert.equal(probe.report.stage,'degraded');
  assert.equal(probe.report.replicasAfterLoss,1);
  // A serial marker or heartbeat alone cannot satisfy post-loss reads.
  assert.equal(await probe.advance(serial(5),5),false);
  assert.equal(probe.report.stage,'degraded');
  assert.deepEqual(await io('read',65536,4096),first);
  assert.equal(await probe.advance(serial(6),6),false);
  assert.equal(probe.report.stage,'after-repair');
  assert.deepEqual(await io('read',196608,4096),gate);
  await io('write',131072,4096,second);await io('flush',0,0);
  assert.deepEqual(await io('read',131072,4096),second);
  assert.equal(await probe.advance(serial(7,true),7),false);
  assert.equal(await probe.advance(serial(8,true),8),false);
  assert.equal(await probe.advance(serial(9,true),9),true);
  assert.equal(probe.report.stage,'passed');
  assert.equal(probe.report.firstReadBytesAfterLoss,4096);
  assert.equal(probe.report.secondWriteBytes,4096);
  console.log('WRITABLE_ACCEPTANCE_STATE_MACHINE_PASSED',JSON.stringify(probe.report,null,2));
}finally{channel?.close();probe?.close();await voters?.close();await harness.close();}
