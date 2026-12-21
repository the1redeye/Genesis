// Standalone Genesis boot, then asynchronous peer enrollment and hot-add.
// The guest must boot with local assets only. Same-host peers are not physical.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {serveTracker} from './tracker.mjs';
import {createChannelMemoryPeer, createChannelStoragePeer} from './shard-link.mjs';
import {localHardware, canHostGuest} from '../smoke/local-hal.mjs';
import {WIDTH} from '../../genesis-ram/pages.mjs';
import {sha256} from '../../genesis-storage/disk.mjs';

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'));
const {chromium} = require('playwright');
const devices = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(devices, '..');
const output = path.join(root, 'build-output');
const hardware = localHardware({storagePath: output});
assert.equal(typeof createChannelMemoryPeer, 'function');
assert.equal(typeof createChannelStoragePeer, 'function');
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
  const until = Date.now() + 60000;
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
  await guest.waitForFunction(() => window.genesisBootReport?.stage === 'passed' || window.genesisBootReport?.stage === 'failed', null, {timeout: 600000});
  const boot = await guest.evaluate(() => window.genesisBootReport);
  assert.equal(boot.stage, 'passed', JSON.stringify(boot.errors || boot));
  assert.equal(boot.providerMode, 'standalone');
  assert.equal(boot.peersRequired, false);
  assert.equal(boot.discoveryStarted, false);
  assert.equal(boot.linuxBooted, true);
  assert.equal(boot.ramBackend, 'genesis-provider-cache');
  assert.equal(boot.cpuBackend, 'provider-executed-tcg');
  assert.equal(boot.localProvider, true);
  assert.ok(boot.reads > 0);
  assert.ok(boot.ramFills > 0);
  assert.ok(boot.ramCommits > 0);
  assert.ok(boot.cpuGrants > 0);
  assert.equal(boot.replicasBefore, 3);
  assert.match(boot.guestProof, /^GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=\S+$/);
  assert.ok(boot.heartbeatCount >= 3);
  assert.equal(boot.hardware.source, 'local-device');
  assert.ok(boot.hardware.cpu.vcpus >= 1);
  assert.ok(boot.hardware.ram.bytes >= 256 * 1024 * 1024);
  assert.ok(boot.hardware.storage.freeBytes > 0);
  assert.equal(boot.hardware.network.available, true);
  assert.equal(boot.hardware.gpu.guestDisplay, 'qemu-stdvga');
  assert.deepEqual(external, []);
  assert.equal(boot.standaloneBootWithoutPeers, true);
  assert.equal(boot.peersRequired, false);
  console.log('GENESIS_STANDALONE_OFFLINE_BOOT_PASSED', JSON.stringify({
    heartbeats: boot.heartbeatCount,
    reads: boot.reads,
    ramFills: boot.ramFills,
    ramCommits: boot.ramCommits,
    cpuGrants: boot.cpuGrants,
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
  }, null, {timeout: 120000});
  const enrolledBeat = await waitHeartbeat(guest, afterDiscovery + 1);
  console.log('GENESIS_PEER_DISCOVERY_ENROLLMENT_PASSED', JSON.stringify(await guest.evaluate(() => window.genesisBootReport.collective)));

  await guest.waitForFunction(() => {
    const adds = window.genesisBootReport?.hotAdded || [];
    return adds.some(item => item.ramPages > 0 && item.cpuEpoch > 0 && item.storageReads > 0);
  }, null, {timeout: 180000}).catch(async error => {
    console.log('HOT_ADD_WAIT', JSON.stringify(await guest.evaluate(() => ({
      error: window.genesisBootReport?.hotAddError || null,
      hotAdded: window.genesisBootReport?.hotAdded || [],
      beats: window.genesisBootReport?.heartbeatCount || 0
    }))));
    throw error;
  });
  const added = await guest.evaluate(() => window.genesisBootReport.hotAdded);
  const before = await guest.evaluate(() => ({
    grants: window.genesisBootReport.cpuGrants,
    fills: window.genesisBootReport.ramFills,
    commits: window.genesisBootReport.ramCommits,
    reads: window.genesisBootReport.reads,
    proof: window.genesisBootReport.guestProof
  }));
  const hotBeat = await waitHeartbeat(guest, enrolledBeat + 1);
  const proof = await guest.evaluate(() => window.genesisBootReport.guestProof);
  assert.equal(proof, boot.guestProof);
  const after = await guest.evaluate(() => ({
    grants: window.genesisBootReport.cpuGrants,
    fills: window.genesisBootReport.ramFills,
    commits: window.genesisBootReport.ramCommits,
    reads: window.genesisBootReport.reads,
    proof: window.genesisBootReport.guestProof
  }));
  assert.ok(after.grants > before.grants);
  assert.ok(after.fills >= before.fills);
  assert.ok(after.commits >= before.commits);
  assert.ok(after.reads >= before.reads);
  assert.equal(after.proof, boot.guestProof);
  console.log('GENESIS_HOT_ADD_PROVIDERS_PASSED', JSON.stringify({heartbeat: hotBeat, added, before, after}));

  const attachedId = added[0].machineId;
  const attachedPage = attachedId === 'peer-a' ? providers[1] : providers[2];
  await guest.evaluate(id => window.genesisDetachProvider(id), attachedId);
  await attachedPage.close();
  const recovered = await guest.evaluate(attachedId => {
    const collective = window.genesisCollective;
    if (collective.snapshot().enrolled.some(peer => peer.machineId === attachedId)) collective.drop(attachedId);
    return {
      snapshot: collective.snapshot(),
      grants: window.genesisBootReport.cpuGrants,
      fills: window.genesisBootReport.ramFills,
      reads: window.genesisBootReport.reads,
      proof: window.genesisBootReport.guestProof
    };
  }, attachedId);
  assert.ok(recovered.snapshot.enrolled.length >= 1);
  assert.equal(recovered.proof, boot.guestProof);
  assert.ok(recovered.grants > 0 && recovered.fills > 0 && recovered.reads > 0);
  await guest.waitForFunction(() => window.genesisBootReport?.localProviderRestored?.ramPages > 0, null, {timeout: 180000});
  const recoveryBeat = await waitHeartbeat(guest, hotBeat + 1);
  console.log('GENESIS_PEER_REMOVAL_RECOVERY_PASSED', JSON.stringify({heartbeat: recoveryBeat, survivors: recovered.snapshot.enrolled.map(peer => peer.machineId)}));

  for (const page of providers) await page.close();
  await guest.waitForFunction(() => !(window.genesisBootReport?.hotAdded || []).length, null, {timeout: 10000});
  const standalone = await guest.evaluate(() => {
    const collective = window.genesisCollective;
    for (const peer of collective.snapshot().enrolled) collective.drop(peer.machineId);
    return collective.snapshot();
  });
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
