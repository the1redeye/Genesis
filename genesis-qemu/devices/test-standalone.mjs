// Standalone Genesis boot, then asynchronous peer enrollment and hot-add.
// The guest must boot with local assets only. Same-host peers are not physical.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {serveTracker} from './tracker.mjs';
import {localHardware, canHostGuest} from '../smoke/local-hal.mjs';
import {WIDTH} from '../../genesis-ram/pages.mjs';
import {sha256} from '../../genesis-storage/disk.mjs';

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'));
const {chromium} = require('playwright');
const devices = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(devices, '..');
const output = path.join(root, 'build-output');
const hardware = localHardware({storagePath: output});
assert.equal(canHostGuest(hardware), true, 'Local device must host the 256 MiB guest');
assert.ok(hardware.cpu.vcpus >= 1);
assert.ok(hardware.ram.bytes >= 256 * 1024 * 1024);
assert.ok(hardware.storage.freeBytes > 0);
assert.equal(hardware.gpu.guestDisplay, 'qemu-stdvga');
assert.equal(hardware.network.available, true);
assert.equal(hardware.source, 'local-device');

const mappings = {
  '/genesis-net/': path.join(root, '../genesis-net'),
  '/genesis-rtc/': path.join(root, '../genesis-rtc'),
  '/genesis-ram/': path.join(root, '../genesis-ram'),
  '/genesis-cpu/': path.join(root, '../genesis-cpu'),
  '/genesis-storage/': path.join(root, '../genesis-storage'),
  '/devices/': path.join(root, 'devices'),
  '/smoke/': path.join(root, 'smoke'),
  '/qemu/': path.join(output, 'qemu-web'),
  '/fixtures/': path.join(output, 'smoke')
};
const vendor = {
  '/vendor/xterm.js': require.resolve('xterm'),
  '/vendor/xterm-pty.js': require.resolve('xterm-pty'),
  '/vendor/xterm.css': path.join(root, 'node_modules/xterm/css/xterm.css')
};
const types = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.iso': 'application/octet-stream', '.json': 'application/json', '.css': 'text/css; charset=utf-8'};

const server = http.createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    if (pathname === '/local-hardware') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(hardware));
      return;
    }
    const vendorFile = vendor[pathname];
    if (vendorFile) {
      res.setHeader('Content-Type', types[path.extname(vendorFile)] || 'application/octet-stream');
      fs.createReadStream(vendorFile).pipe(res);
      return;
    }
    const prefix = Object.keys(mappings).find(item => pathname.startsWith(item));
    if (!prefix) throw Error('missing');
    const base = mappings[prefix];
    const file = path.resolve(base, pathname.slice(prefix.length));
    if (!file.startsWith(base + path.sep) || !fs.statSync(file).isFile()) throw Error('missing');
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const key = 'standalone-collective-key';
const browser = await chromium.launch({headless: true});
const context = await browser.newContext();
const external = [];
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    external.push(url.href);
    return route.abort();
  }
  return route.continue();
});

async function heartbeat(page) {
  return page.evaluate(() => window.genesisBootReport?.heartbeatCount || 0);
}
async function waitHeartbeat(page, minimum) {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    const count = await heartbeat(page);
    if (count >= minimum) return count;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error('Guest heartbeat did not advance to ' + minimum);
}

let tracker = null;
const providers = [];
try {
  const guest = await context.newPage();
  const sockets = [];
  guest.on('websocket', socket => sockets.push(socket.url()));
  await guest.goto(origin + '/smoke/index.html?guest=linux&providers=standalone');
  await guest.waitForFunction(() => window.genesisBootReport?.stage === 'passed' || window.genesisBootReport?.stage === 'failed', null, {timeout: 180000});
  const boot = await guest.evaluate(() => window.genesisBootReport);
  assert.equal(boot.stage, 'passed', JSON.stringify(boot.errors || boot));
  assert.equal(boot.providerMode, 'standalone');
  assert.equal(boot.peersRequired, false);
  assert.equal(boot.discoveryStarted, false);
  assert.equal(boot.linuxBooted, true);
  assert.equal(boot.reads, 0);
  assert.equal(boot.replicasBefore, 0);
  assert.match(boot.guestProof, /^GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=\S+$/);
  assert.ok(boot.heartbeatCount >= 3);
  assert.equal(boot.hardware.source, 'local-device');
  assert.ok(boot.hardware.cpu.vcpus >= 1);
  assert.ok(boot.hardware.ram.bytes >= 256 * 1024 * 1024);
  assert.ok(boot.hardware.storage.freeBytes > 0);
  assert.equal(boot.hardware.network.available, true);
  assert.equal(boot.hardware.gpu.guestDisplay, 'qemu-stdvga');
  assert.deepEqual(external, []);
  assert.deepEqual(sockets, []);
  console.log('GENESIS_STANDALONE_OFFLINE_BOOT_PASSED', JSON.stringify({
    heartbeats: boot.heartbeatCount,
    vcpus: boot.hardware.cpu.vcpus,
    ramBytes: boot.hardware.ram.bytes,
    storageFreeBytes: boot.hardware.storage.freeBytes,
    gpu: boot.hardware.gpu,
    networkInterfaces: boot.hardware.network.interfaces.length
  }));
  console.log('GENESIS_LOCAL_LINUX_VM_PASSED', JSON.stringify({kernel: boot.guestKernel, heartbeats: boot.heartbeatCount}));

  const bootBeat = await heartbeat(guest);
  tracker = await serveTracker();
  await guest.evaluate(({trackerUrl, key}) => window.genesisStartDiscovery(trackerUrl, key), {trackerUrl: tracker.wsUrl, key});
  await guest.waitForFunction(() => window.genesisBootReport?.discoveryStarted === true, null, {timeout: 10000});
  const afterDiscovery = await waitHeartbeat(guest, bootBeat + 1);
  console.log('GENESIS_NETWORK_AFTER_BOOT_PASSED', JSON.stringify({heartbeatBefore: bootBeat, heartbeatAfter: afterDiscovery}));

  async function openProvider(machine, providerKey) {
    const page = await context.newPage();
    providers.push(page);
    const trackerUrl = tracker.wsUrl;
    await page.goto(origin + '/devices/provider.html?tracker=' + encodeURIComponent(trackerUrl) +
      '&machine=' + encodeURIComponent(machine) + '&region=local&cpu=1&ram=1&storage=1&key=' + encodeURIComponent(providerKey));
    await page.waitForFunction(() => window.genesisProvider || window.genesisPeerError, null, {timeout: 15000});
    const error = await page.evaluate(() => window.genesisPeerError || '');
    if (error) throw Error(error);
    return page;
  }
  await openProvider('peer-bad', 'wrong-collective-key');
  await openProvider('peer-a', key);
  await openProvider('peer-b', key);
  await guest.waitForFunction(() => {
    const collective = window.genesisBootReport?.collective;
    return collective?.enrolled?.some(peer => peer.machineId === 'peer-a') &&
      collective?.enrolled?.some(peer => peer.machineId === 'peer-b') &&
      collective?.rejected?.includes('peer-bad') &&
      !collective.enrolled.some(peer => peer.machineId === 'peer-bad');
  }, null, {timeout: 30000});
  const enrolledBeat = await waitHeartbeat(guest, afterDiscovery + 1);
  console.log('GENESIS_PEER_DISCOVERY_ENROLLMENT_PASSED', JSON.stringify(await guest.evaluate(() => window.genesisBootReport.collective)));

  const ramPage = Array.from({length: WIDTH}, (_, index) => (index * 17 + 9) & 255);
  const storageBytes = Array.from(new TextEncoder().encode('genesis-standalone-storage'));
  const cpuBytes = Array.from({length: 64}, (_, index) => index ^ 0x5a);
  const storageHash = await sha256(Uint8Array.from(storageBytes));
  const cpuHash = await sha256(Uint8Array.from(cpuBytes));
  const added = await guest.evaluate(async payload => {
    const collective = window.genesisCollective;
    const swarm = window.genesisSwarm;
    const first = await collective.hotAdd(swarm, 'peer-a', payload);
    const second = await collective.hotAdd(swarm, 'peer-b', payload);
    return {first, second, snapshot: collective.snapshot()};
  }, {
    ramPage: Uint8Array.from(ramPage),
    storageBytes: Uint8Array.from(storageBytes),
    cpuBytes: Uint8Array.from(cpuBytes),
    storageHash,
    cpuHash
  });
  assert.equal(added.first.ram && added.first.storage && added.first.cpu, true);
  assert.equal(added.second.ram && added.second.storage && added.second.cpu, true);
  assert.equal(added.first.cpuExecution, 'local-qemu');
  const hotBeat = await waitHeartbeat(guest, enrolledBeat + 1);
  const proof = await guest.evaluate(() => window.genesisBootReport.guestProof);
  assert.equal(proof, boot.guestProof);
  console.log('GENESIS_HOT_ADD_PROVIDERS_PASSED', JSON.stringify({heartbeat: hotBeat, added: [added.first.machineId, added.second.machineId]}));

  await providers[1].close();
  const recovered = await guest.evaluate(async expected => {
    const collective = window.genesisCollective;
    collective.drop('peer-a');
    const page = await collective.readRam('peer-b');
    return {page: [...page], snapshot: collective.snapshot(), same: page.length === expected.length && page.every((byte, index) => byte === expected[index])};
  }, ramPage);
  assert.equal(recovered.same, true);
  assert.equal(recovered.snapshot.enrolled.length, 1);
  const recoveryBeat = await waitHeartbeat(guest, hotBeat + 1);
  console.log('GENESIS_PEER_REMOVAL_RECOVERY_PASSED', JSON.stringify({heartbeat: recoveryBeat, survivors: recovered.snapshot.enrolled.map(peer => peer.machineId)}));

  await providers[2].close();
  const standalone = await guest.evaluate(() => window.genesisCollective.drop('peer-b'));
  assert.equal(standalone.mode, 'standalone');
  assert.equal(standalone.enrolled.length, 0);
  assert.equal(canHostGuest(hardware), true);
  const finalBeat = await waitHeartbeat(guest, recoveryBeat + 1);
  const finalProof = await guest.evaluate(() => ({
    proof: window.genesisBootReport.guestProof,
    rebooted: window.genesisBootReport.guestRebooted,
    boots: 1
  }));
  assert.equal(finalProof.proof, boot.guestProof);
  assert.equal(finalProof.rebooted, false);
  console.log('GENESIS_RETURN_TO_STANDALONE_PASSED', JSON.stringify({heartbeat: finalBeat, mode: standalone.mode, localRamBytes: hardware.ram.bytes}));
  assert.deepEqual(external, []);
} finally {
  await browser.close();
  server.close();
  if (tracker) await tracker.close();
}
