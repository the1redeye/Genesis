import assert from 'node:assert/strict';
import {createCpuFabric, createCpuPeer} from './fabric.mjs';

const peers = [0, 1, 2, 3].map(i => createCpuPeer('cpu-' + i));
const cpu = createCpuFabric(peers.slice(0, 3));
const grant = cpu.grant();
assert.equal(grant.owner, 'cpu-0');
const state = Uint8Array.from({length: 128}, (_, i) => i ^ 0x5a);
assert.equal(await cpu.commit(state), 1);
const restored = await cpu.restore();
assert.equal(restored.epoch, 1);
assert.deepEqual(restored.bytes, state);
const loss = cpu.lose('cpu-0');
assert.equal(loss.owner, 'cpu-1');
assert.equal(cpu.replicas(), 2);
cpu.grant();
assert.equal(await cpu.commit(state.map(x => x ^ 1)), 2);
const afterLoss = await cpu.restore();
assert.equal(afterLoss.epoch, 2);
await cpu.replace(peers[3]);
assert.equal(cpu.replicas(), 3);
assert.deepEqual((await cpu.restore()).bytes, afterLoss.bytes);
console.log('GENESIS_CPU_FABRIC_PASSED', JSON.stringify({
  epoch: cpu.epoch(), grants: cpu.grants(), lost: cpu.lost(), replicas: cpu.replicas()
}));
