// Same-host process and LAN-address test for remote CPU, RAM and storage providers.
// Connecting over this machine's own address is not physical distribution.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import os from 'node:os';
import {createPhysicalMemory, PAGE} from '../../genesis-ram/physical.mjs';
import {encode} from '../../genesis-ram/pages.mjs';
import {startAgent} from './agent.mjs';
import {createRemoteMemoryPeer} from './remote-ram.mjs';
import {announceProvider, listenForProviders} from './discover.mjs';
import {createEnrollment, serveEnrollment} from './enroll.mjs';
import {machineIdentity} from './identity.mjs';

const token = randomBytes(24).toString('hex');
function localBind() {
  if (process.env.GENESIS_PROVIDER_BIND) return process.env.GENESIS_PROVIDER_BIND;
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if ((entry.family === 'IPv4' || entry.family === 4) && !entry.internal) return entry.address;
    }
  }
  return '127.0.0.1';
}
const bind = localBind();
const agents = [];
async function launch(role) {
  const child = spawn(process.execPath, [new URL('./agent.mjs', import.meta.url).pathname, '--role', role, '--bind', bind, '--port', '0'], {
    env: {...process.env, GENESIS_PROVIDER_TOKEN: token},
    stdio: ['ignore', 'pipe', 'inherit']
  });
  agents.push(child);
  const ready = once(child.stdout, 'data').then(([line]) => String(line));
  const failed = once(child, 'exit').then(([code]) => {
    throw Error('Provider agent exited before listening: ' + code);
  });
  const text = await Promise.race([ready, failed]);
  const started = JSON.parse(text.slice(text.indexOf('{')));
  return started;
}

const enrollment = createEnrollment({staleMs: 800});
const directory = await serveEnrollment(enrollment);
const local = machineIdentity();
try {
  const ramAgents = [];
  for (let i = 0; i < 7; i++) ramAgents.push(await launch('ram'));
  const cpu = await launch('cpu');
  const storage = await launch('storage');
  for (const agent of [...ramAgents, cpu, storage]) {
    const hello = await (await fetch(agent.origin + '/v1/hello')).json();
    assert.equal(hello.machineId, local.machineId);
    const enrolled = await fetch('http://127.0.0.1:' + directory.port + '/v1/providers', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({role: agent.role, label: agent.role + '-' + agent.port, machineId: hello.machineId, physical: true})
    });
    const record = await enrolled.json();
    assert.equal(record.physical, false);
  }

  const peers = ramAgents.map((agent, index) => createRemoteMemoryPeer({
    id: 'remote-ram-' + index, origin: agent.origin, token
  }));
  const memory = createPhysicalMemory(peers.slice(0, 5), 8);
  const payload = Uint8Array.from({length: PAGE}, (_, i) => (i * 13 + 7) & 255);
  await memory.commit(2, payload);
  assert.deepEqual(await memory.fill(2), payload);
  const lost = await memory.lose([0, 1]);
  assert.equal(lost.length, 2);
  assert.deepEqual(await memory.fill(2), payload);
  await memory.repair(peers.slice(2, 7));
  assert.deepEqual(await memory.fill(2), payload);

  const checkpoint = Buffer.from('genesis-cpu-checkpoint-v1');
  for (const origin of [cpu.origin]) {
    const put = await fetch(origin + '/v1/cpu/checkpoint', {method: 'PUT', headers: {authorization: 'Bearer ' + token}, body: checkpoint});
    assert.equal(put.status, 204);
    const got = Buffer.from(await (await fetch(origin + '/v1/cpu/checkpoint', {headers: {authorization: 'Bearer ' + token}})).arrayBuffer());
    assert.deepEqual(got, checkpoint);
    const execute = await fetch(origin + '/v1/cpu/execute', {method: 'POST', headers: {authorization: 'Bearer ' + token}});
    assert.equal(execute.status, 409);
    assert.equal((await execute.json()).executed, false);
  }

  const object = Buffer.from('genesis-storage-object');
  const hash = createHash('sha256').update(object).digest('hex');
  assert.equal((await fetch(storage.origin + '/v1/storage/' + hash, {method: 'PUT', headers: {authorization: 'Bearer ' + token}, body: object})).status, 204);
  assert.deepEqual(Buffer.from(await (await fetch(storage.origin + '/v1/storage/' + hash, {headers: {authorization: 'Bearer ' + token}})).arrayBuffer()), object);

  const listening = listenForProviders({timeoutMs: 1200});
  await listening.ready;
  const announcer = announceProvider({role: 'ram', port: Number(new URL(ramAgents[0].origin).port), bind});
  await announcer.ready;
  const seen = await listening;
  announcer.close();
  assert.ok(seen.some(peer => peer.role === 'ram' && peer.port === ramAgents[0].port), JSON.stringify(seen));
  assert.equal(seen.every(peer => peer.physical === false), true);

  const listed = await (await fetch('http://127.0.0.1:' + directory.port + '/v1/providers')).json();
  assert.equal(listed.physicalNetworkPeers, false);
  console.log('GENESIS_REMOTE_PROVIDER_PROCESSES_PASSED', JSON.stringify({
    ramAgents: ramAgents.length,
    bind,
    physicalNetworkPeers: false,
    discovered: seen.length,
    shards: encode(payload).length
  }));
} finally {
  for (const child of agents) child.kill('SIGTERM');
  directory.server.close();
}
