import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {startPhysicalRamFabric, createGenesisRamMailbox, RAM_COMMAND} from './qemu-mailbox.mjs';

const {memory} = startPhysicalRamFabric(8);
const mailbox = createGenesisRamMailbox(memory, {});
const page = Uint8Array.from({length: 4096}, (_, i) => i & 255);
await memory.commit(1, page);

let worker;
const result = await new Promise((resolve, reject) => {
  worker = new Worker(`
    const {parentPort, workerData} = require('node:worker_threads');
    const {token} = workerData;
    const buffer = new SharedArrayBuffer(4 + 4096);
    const flag = new Int32Array(buffer, 0, 1);
    const channel = new BroadcastChannel('genesis-ram-v147:' + token);
    channel.postMessage({op:'fill', page:1, count:1, buffer});
    const started = Date.now();
    while (Atomics.load(flag, 0) === 0 && Date.now() - started < 2000) Atomics.wait(flag, 0, 0, 50);
    parentPort.postMessage({status: Atomics.load(flag, 0), bytes: [...new Uint8Array(buffer, 4, 8)]});
  `, {eval: true, workerData: {token: mailbox.token}});
  worker.on('message', resolve);
  worker.on('error', reject);
});
assert.equal(result.status, 1);
assert.deepEqual(result.bytes, [0,1,2,3,4,5,6,7]);
mailbox.close();
await worker.terminate();
console.log('GENESIS_RAM_MAILBOX_PASSED', RAM_COMMAND);
