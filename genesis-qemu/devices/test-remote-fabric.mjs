// Remote RAM fabric used by the browser boot path.
// Providers on this host are not physical devices.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import os from 'node:os';
import {PAGE} from '../../genesis-ram/physical.mjs';
import {createEnrollment, serveEnrollment} from './enroll.mjs';
import {startRemoteRamFabric} from './remote-fabric.mjs';
import {machineIdentity} from './identity.mjs';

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
async function launch() {
  const child = spawn(process.execPath, [new URL('./agent.mjs', import.meta.url).pathname, '--role', 'ram', '--bind', bind, '--port', '0'], {
    env: {...process.env, GENESIS_PROVIDER_TOKEN: token, GENESIS_PROVIDER_ORIGIN: 'https://genesis-bz8.pages.dev'},
    stdio: ['ignore', 'pipe', 'inherit']
  });
  agents.push(child);
  const ready = once(child.stdout, 'data').then(([line]) => String(line));
  const failed = once(child, 'exit').then(([code]) => { throw Error('Provider agent exited before listening: ' + code); });
  const text = await Promise.race([ready, failed]);
  return JSON.parse(text.slice(text.indexOf('{')));
}

const enrollment = createEnrollment();
const directory = await serveEnrollment(enrollment);
const local = machineIdentity();
try {
  const ramAgents = [];
  for (let i = 0; i < 7; i++) ramAgents.push(await launch());
  for (const agent of ramAgents) {
    const hello = await (await fetch(agent.origin + '/v1/hello', {headers: {origin: 'https://genesis-bz8.pages.dev'}})).json();
    assert.equal(hello.machineId, local.machineId);
    const enrolled = await fetch('http://127.0.0.1:' + directory.port + '/v1/providers', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({role: 'ram', label: 'ram-' + agent.port, machineId: hello.machineId, origin: agent.origin})
    });
    assert.equal(enrolled.status, 201);
    assert.equal((await enrolled.json()).physical, false);
  }
  const preflight = await fetch(ramAgents[0].origin + '/v1/ram/1', {
    method: 'OPTIONS',
    headers: {origin: 'https://genesis-bz8.pages.dev', 'access-control-request-method': 'PUT'}
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://genesis-bz8.pages.dev');

  const listed = await (await fetch('http://127.0.0.1:' + directory.port + '/v1/providers')).json();
  assert.equal(listed.physicalNetworkPeers, false);
  const fabric = startRemoteRamFabric(listed.providers, token, 8);
  const payload = Uint8Array.from({length: PAGE}, (_, i) => (i * 9 + 3) & 255);
  await fabric.memory.commit(1, payload);
  assert.deepEqual(await fabric.memory.fill(1), payload);
  await fabric.memory.lose([0, 1]);
  assert.deepEqual(await fabric.memory.fill(1), payload);
  await fabric.memory.repair(fabric.peers.slice(2, 7));
  assert.deepEqual(await fabric.memory.fill(1), payload);
  console.log('GENESIS_REMOTE_RAM_FABRIC_PASSED', JSON.stringify({bind, physicalNetworkPeers: false, providers: listed.providers.length}));
} finally {
  for (const child of agents) child.kill('SIGTERM');
  directory.server.close();
}
