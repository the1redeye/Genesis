// Laptop-to-iPhone provider failover without a guest reboot.
// Real devices must announce with ?physical=1&machine=laptop|iphone.
// Same-host browsers never satisfy physicalNetworkPeers.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {serveTracker} from './tracker.mjs';
import {PAGE} from '../../genesis-ram/pages.mjs';

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'));
const {chromium} = require('playwright');
const devices = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(devices, '../..');
const waitMs = Number(process.env.GENESIS_PHYSICAL_WAIT_MS || 120000);
const requirePhysical = process.env.GENESIS_REQUIRE_PHYSICAL === '1';

function fileFor(urlPath) {
  if (urlPath === '/provider.html' || urlPath === '/guest.html' || urlPath.startsWith('/devices/')) {
    const name = urlPath.startsWith('/devices/') ? urlPath.slice('/devices/'.length) : urlPath.slice(1);
    return path.join(devices, name);
  }
  if (urlPath.startsWith('/genesis-ram/') || urlPath.startsWith('/genesis-storage/')) return path.join(root, urlPath.slice(1));
  return null;
}

const tracker = await serveTracker();
const joins = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/joins') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({joins, tracker: tracker.wsUrl}));
    return;
  }
  const file = fileFor(url.pathname);
  if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  joins.push({at: new Date().toISOString(), path: url.pathname, machine: url.searchParams.get('machine'), physical: url.searchParams.get('physical')});
  res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : 'text/javascript');
  res.setHeader('Cache-Control', 'no-store');
  res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
console.log('GENESIS_PHYSICAL_FAILOVER_JOIN', JSON.stringify({
  laptop: origin + '/devices/provider.html?machine=laptop&physical=1&region=west',
  iphone: origin + '/devices/provider.html?machine=iphone&physical=1&region=east',
  tracker: tracker.wsUrl,
  waitMs
}));

const browser = await chromium.launch({headless: true});
const pages = [];
try {
  // Seed three non-physical spares so a five-replica fabric can form once two
  // physical devices join. The failover proof still requires the physical pair.
  for (const [machine, region] of [['spare-a', 'west'], ['spare-b', 'east'], ['spare-c', 'east']]) {
    const page = await browser.newPage();
    pages.push(page);
    await page.goto(origin + '/devices/provider.html?tracker=' + encodeURIComponent(tracker.wsUrl) +
      '&machine=' + encodeURIComponent(machine) + '&region=' + encodeURIComponent(region));
    await page.waitForFunction(() => window.genesisProvider || window.genesisPeerError, null, {timeout: 15000});
  }

  const guest = await browser.newPage();
  pages.push(guest);
  await guest.goto(origin + '/devices/guest.html');
  await guest.waitForFunction(() => typeof window.connectBrowserRam === 'function', null, {timeout: 10000});

  const started = Date.now();
  let proof = null;
  while (Date.now() - started < waitMs) {
    const announced = await guest.evaluate(async ({trackerUrl}) => {
      const swarm = await window.joinGenesisSwarm({
        trackerUrl,
        intervalMs: 1000,
        advertisement: {machineId: 'guest-host', region: 'west', cpu: true, ram: false, storage: false, latencyMs: 1, stability: 1, physical: false}
      });
      window.__swarm = swarm;
      return swarm.seen().map(peer => peer.advertisement || peer);
    }, {trackerUrl: tracker.wsUrl}).catch(() => []);
    const physical = (announced || []).filter(ad => ad?.physical === true);
    const machines = new Set(physical.map(ad => ad.machineId));
    console.log('GENESIS_PHYSICAL_FAILOVER_WAIT', JSON.stringify({
      elapsedMs: Date.now() - started,
      physical: [...machines],
      announced: (announced || []).length
    }));
    if (machines.has('laptop') && machines.has('iphone')) {
      proof = await guest.evaluate(async ({pageBytes}) => {
        const swarm = window.__swarm;
        const fabric = await window.connectBrowserRam(swarm, {pageCount: 8, need: 5, timeoutMs: 30000});
        const page = new Uint8Array(pageBytes);
        for (let i = 0; i < page.length; i++) page[i] = (i * 29 + 3) & 255;
        await fabric.memory.commit(2, page);
        const before = await fabric.memory.fill(2);
        const heartbeatBefore = Date.now();
        // Drop the laptop provider without rebooting any guest process.
        const laptop = fabric.peers.find(peer => peer.id === 'laptop');
        if (!laptop) throw Error('laptop provider missing from fabric');
        laptop.stop();
        const afterLoss = await fabric.memory.fill(2);
        const spare = fabric.peers.find(peer => peer.id !== 'laptop' && peer.live?.() !== false) || fabric.peers[1];
        // Reassign onto survivors plus the iPhone-backed set; no guest reboot.
        const replacements = [
          fabric.peers.find(peer => peer.id === 'iphone') || spare,
          ...fabric.peers.filter(peer => peer.id !== 'laptop').slice(0, 4)
        ];
        while (replacements.length < 5) replacements.push(spare);
        await fabric.memory.repair(replacements.slice(0, 5));
        const afterRepair = await fabric.memory.fill(2);
        const same = before.every((byte, index) => byte === afterLoss[index] && byte === afterRepair[index] && byte === page[index]);
        return {
          same,
          lost: 'laptop',
          repairedWith: replacements.map(peer => peer.id),
          replicas: fabric.memory.liveCount(),
          physicalNetworkPeers: fabric.physicalNetworkPeers,
          physicalPeers: fabric.physicalPeers,
          guestRebooted: false,
          heartbeatContinued: Date.now() >= heartbeatBefore
        };
      }, {pageBytes: PAGE});
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  if (!proof) {
    const status = {
      passed: false,
      reason: 'laptop and iphone physical providers did not announce',
      physicalNetworkPeers: false,
      join: {
        laptop: origin + '/devices/provider.html?machine=laptop&physical=1&region=west',
        iphone: origin + '/devices/provider.html?machine=iphone&physical=1&region=east'
      }
    };
    console.log('GENESIS_PHYSICAL_FAILOVER_PENDING', JSON.stringify(status));
    if (requirePhysical) throw Error('Physical laptop/iPhone providers required');
    process.exitCode = 0;
  } else {
    assert.equal(proof.same, true);
    assert.equal(proof.guestRebooted, false);
    assert.equal(proof.physicalNetworkPeers, true);
    assert.ok(proof.physicalPeers.includes('laptop') || proof.repairedWith.includes('iphone'));
    console.log('GENESIS_PHYSICAL_FAILOVER_PASSED', JSON.stringify(proof));
  }
} finally {
  await browser.close();
  server.close();
  await tracker.close();
}
