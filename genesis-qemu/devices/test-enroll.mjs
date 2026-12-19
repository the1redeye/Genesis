import assert from 'node:assert/strict';
import {createEnrollment, serveEnrollment} from './enroll.mjs';

const enrollment = createEnrollment();
const {server, port} = await serveEnrollment(enrollment);
const origin = 'http://127.0.0.1:' + port;
async function post(path, body) {
  const response = await fetch(origin + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  const data = await response.json();
  assert.equal(response.ok, true, data.error || path);
  return data;
}
try {
  const ram = await post('/v1/providers', {role: 'ram', label: 'local-ram-a', physical: true, machineId: 'ffffffffffffffffffffffffffffffff'});
  const cpu = await post('/v1/providers', {role: 'cpu', label: 'local-cpu-a', physical: true});
  const storage = await post('/v1/providers', {role: 'storage', label: 'local-storage-a', physical: true});
  await post('/v1/heartbeat', {id: ram.id, token: ram.token});
  const replacement = await post('/v1/replace', {id: cpu.id, token: cpu.token, label: 'local-cpu-b', physical: false});
  assert.equal(replacement.replaced, cpu.id);
  const listed = await (await fetch(origin + '/v1/providers')).json();
  assert.equal(listed.providers.length, 4);
  assert.equal(listed.physicalNetworkPeers, false);
  assert.equal(listed.providers.every(provider => provider.physical === false), true);
  assert.equal(listed.providers.find(p => p.id === cpu.id).online, false);
  assert.equal(listed.providers.find(p => p.id === replacement.id).role, 'cpu');
  assert.equal(storage.role, 'storage');
  console.log('GENESIS_PROVIDER_ENROLLMENT_PASSED', JSON.stringify({providers: listed.providers.length, physicalNetworkPeers: false}));
} finally {
  server.close();
}
