// Remote CPU checkpoints and storage objects on separate provider processes.
// Same-host processes are not physical distribution, and CPU execution stays local.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import os from 'node:os';
import {createCpuFabric} from '../../genesis-cpu/fabric.mjs';
import {createRemoteCpuPeer} from './remote-cpu.mjs';

const token = randomBytes(24).toString('hex');
function localBind() {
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
  const failed = once(child, 'exit').then(([code]) => { throw Error('Provider agent exited before listening: ' + code); });
  const text = await Promise.race([ready, failed]);
  return JSON.parse(text.slice(text.indexOf('{')));
}

try {
  const cpuAgents = [];
  for (let i = 0; i < 4; i++) cpuAgents.push(await launch('cpu'));
  const peers = cpuAgents.map((agent, index) => createRemoteCpuPeer({
    id: 'remote-cpu-' + index, origin: agent.origin, token
  }));
  const fabric = createCpuFabric(peers.slice(0, 3));
  const state = Uint8Array.from({length: 128}, (_, i) => i ^ 0x3c);
  assert.equal(await fabric.commit(state), 1);
  assert.deepEqual((await fabric.restore()).bytes, state);
  fabric.lose('remote-cpu-0');
  assert.deepEqual((await fabric.restore()).bytes, state);
  await fabric.replace(peers[3]);
  assert.deepEqual((await fabric.restore()).bytes, state);
  const rejoined = cpuAgents.slice(1, 4).map((agent, index) => createRemoteCpuPeer({
    id: 'rejoined-cpu-' + index, origin: agent.origin, token
  }));
  const restored = createCpuFabric(rejoined);
  assert.deepEqual((await restored.restore()).bytes, state);
  assert.equal(await rejoined[0].epoch(), await peers[1].epoch());
  const execute = await fetch(cpuAgents[3].origin + '/v1/cpu/execute', {
    method: 'POST', headers: {authorization: 'Bearer ' + token}
  });
  assert.equal(execute.status, 409);
  assert.equal((await execute.json()).executed, false);

  const storageAgents = [];
  for (let i = 0; i < 3; i++) storageAgents.push(await launch('storage'));
  const object = Buffer.from('genesis-remote-storage');
  const hash = createHash('sha256').update(object).digest('hex');
  for (const agent of storageAgents) {
    const put = await fetch(agent.origin + '/v1/storage/' + hash, {
      method: 'PUT', headers: {authorization: 'Bearer ' + token}, body: object
    });
    assert.equal(put.status, 204);
  }
  const stopped = agents[cpuAgents.length];
  stopped.kill('SIGTERM');
  await once(stopped, 'exit');
  const survivor = storageAgents[1];
  const got = Buffer.from(await (await fetch(survivor.origin + '/v1/storage/' + hash, {
    headers: {authorization: 'Bearer ' + token}
  })).arrayBuffer());
  assert.deepEqual(got, object);
  console.log('GENESIS_REMOTE_CPU_STORAGE_PASSED', JSON.stringify({
    bind, physicalNetworkPeers: false, cpuExecution: 'local-qemu-only'
  }));
} finally {
  for (const child of agents) child.kill('SIGTERM');
}
