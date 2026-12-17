// Actual process failures and transport. Linux runs separately in QEMU.
import assert from 'node:assert/strict';
import {startRamPeers} from './harness.mjs';
import {capacityStore} from './capacity.mjs';
const h=await startRamPeers('http://127.0.0.1:9876',9);
try{
  const config=h.configs,report={};
  await h.kill([0,1]);
  const store=capacityStore([config[5],config[6],...config.slice(2,5)],report,
    {spares:config.slice(7),threshold:256,minimum:32,kill:()=>h.kill([2,3])});
  const data=Array.from({length:16},()=>crypto.getRandomValues(new Uint8Array(65536)));
  const slot=i=>1+i*16;
  for(let i=0;i<15;i++)await store.write(slot(i),data[i]);
  assert.deepEqual(await store.read(1,16),data[0]);
  assert.deepEqual(report.capacity.lost,[]);
  await store.write(slot(15),data[15]);
  assert.deepEqual(await store.read(1,16),data[0]);
  assert.equal(report.capacity.lost.length,2);
  assert.equal(report.capacity.repaired,0);
  await assert.rejects(store.finishRepair(),/Missing degraded/);
  // Rewrite four pending slots after loss. Repair must skip these versions.
  const patch=crypto.getRandomValues(new Uint8Array(4*4096));
  await store.write(slot(9)+3,patch);
  data[9].set(patch,3*4096);
  assert.deepEqual(await store.read(slot(1),16),data[1]);
  assert.equal(report.capacity.degradedReads,32);
  assert.ok(report.capacity.repaired>0);
  await store.finishRepair();
  assert.equal(report.capacity.verifiedWithSpares,252);
  assert.equal(report.capacity.replacedByWrite,4);
  assert.equal(report.capacity.readSlots,32);
  await h.kill([4]);
  for(let i=0;i<data.length;i++)assert.deepEqual(await store.read(slot(i),16),data[i]);
  console.log('PRESSURE_REPAIR_REGRESSION_PASSED',JSON.stringify(report.capacity));
}finally{await h.close();}

const w=await startRamPeers('http://127.0.0.1:9876',9);
try{
  const config=w.configs,report={};
  await w.kill([0,1]);
  const store=capacityStore([config[5],config[6],...config.slice(2,5)],report,
    {trigger:'write',spares:config.slice(7),threshold:16,minimum:16,kill:()=>w.kill([2,3])});
  const before=crypto.getRandomValues(new Uint8Array(65536));
  const after=crypto.getRandomValues(new Uint8Array(65536));
  await store.write(1,before);
  assert.deepEqual(await store.read(1,16),before);
  assert.equal(report.capacity.lost.length,0);
  await store.write(17,after);
  assert.equal(report.capacity.lost.length,2);
  assert.equal(report.capacity.writesAfterLoss,1);
  assert.deepEqual(await store.read(17,16),after);
  assert.deepEqual(await store.read(1,16),before);
  await store.finishRepair();
  assert.equal(report.capacity.verifiedWithSpares,16);
  console.log('WRITE_LOSS_REGRESSION_PASSED',JSON.stringify(report.capacity));
}finally{await w.close();}
