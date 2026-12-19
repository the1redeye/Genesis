import assert from 'node:assert/strict';
import {createPhysicalMemory, createMemoryPeer, PAGE} from './physical.mjs';

const peers = Array.from({length: 7}, (_, i) => createMemoryPeer('ram-' + i));
const ram = createPhysicalMemory(peers.slice(0, 5), 32);
const blank = await ram.fill(0);
assert.equal(blank.length, PAGE);
assert.ok(blank.every(b => b === 0));
assert.equal(ram.stats.zeroFills, 1);

const payload = Uint8Array.from({length: PAGE}, (_, i) => (i * 17 + 9) & 255);
assert.equal(await ram.commit(3, payload), 1);
assert.deepEqual(await ram.fill(3), payload);
assert.equal(ram.stats.providerFills, 1);

const batch = new Uint8Array(PAGE * 2);
batch.set(payload, 0);
batch[PAGE] = 42;
await ram.commitRange(4, batch);
const back = await ram.fillRange(4, 2);
assert.deepEqual(back.subarray(0, PAGE), payload);
assert.equal(back[PAGE], 42);

const lost = await ram.lose([0, 1]);
assert.deepEqual(lost, ['ram-0', 'ram-1']);
assert.equal(ram.liveCount(), 3);
assert.deepEqual(await ram.fill(3), payload);

const repaired = await ram.repair([peers[2], peers[3], peers[4], peers[5], peers[6]]);
assert.equal(repaired, 3);
assert.equal(ram.liveCount(), 5);
assert.deepEqual(await ram.fill(3), payload);
await ram.lose([3]);
assert.deepEqual(await ram.fillRange(4, 2).then(b => b.subarray(0, PAGE)), payload);
console.log('GENESIS_PHYSICAL_RAM_PASSED', JSON.stringify(ram.stats));
