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
  const ram = await post('/v1/providers', {role: 'ram', label: 'local-ram-a', physical: true, machineId: 'ffffffffffffffffffffffffffffffff', origin: 'http://127.0.0.1:41001'});
  const cpu = await post('/v1/providers', {role: 'cpu', label: 'local-cpu-a', physical: true, origin: 'http://127.0.0.1:41002'});
  const storage = await post('/v1/providers', {role: 'storage', label: 'local-storage-a', physical: true, origin: 'http://127.0.0.1:41003'});
  await post('/v1/heartbeat', {id: ram.id, token: ram.token});
  const replacement = await post('/v1/replace', {id: cpu.id, token: cpu.token, label: 'local-cpu-b', physical: false, origin: 'http://127.0.0.1:41004'});
  assert.equal(replacement.replaced, cpu.id);
  const listed = await (await fetch(origin + '/v1/providers')).json();
  assert.equal(listed.providers.length, 4);
  assert.equal(listed.physicalNetworkPeers, false);
  assert.equal(listed.providers.every(provider => provider.physical === false), true);
  assert.equal(listed.providers.find(p => p.id === cpu.id).online, false);
  assert.equal(listed.providers.find(p => p.id === replacement.id).role, 'cpu');
  assert.equal(listed.providers.find(p => p.id === replacement.id).origin, 'http://127.0.0.1:41004');
  assert.equal(listed.providers.find(p => p.id === ram.id).origin, 'http://127.0.0.1:41001');
  assert.equal(storage.role, 'storage');
  const guarded = createEnrollment();
  const lan = await serveEnrollment(guarded, 0, '127.0.0.1', 'enroll-token-enroll-token-enroll');
  try {
    const denied = await fetch('http://127.0.0.1:' + lan.port + '/v1/providers');
    assert.equal(denied.status, 401);
    const allowed = await fetch('http://127.0.0.1:' + lan.port + '/v1/providers', {
      headers: {authorization: 'Bearer enroll-token-enroll-token-enroll'}
    });
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).physicalNetworkPeers, false);
  } finally {
    lan.server.close();
  }
  console.log('GENESIS_PROVIDER_ENROLLMENT_PASSED', JSON.stringify({providers: listed.providers.length, physicalNetworkPeers: false}));
} finally {
  server.close();
}
