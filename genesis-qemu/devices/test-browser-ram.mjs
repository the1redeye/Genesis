// Browser providers hold guest RAM shards over direct WebRTC.
// Providers on this host stay non-physical.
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

function fileFor(urlPath) {
  if (urlPath === '/provider.html' || urlPath === '/guest.html' || urlPath.startsWith('/devices/')) {
    const name = urlPath.startsWith('/devices/') ? urlPath.slice('/devices/'.length) : urlPath.slice(1);
    return path.join(devices, name);
  }
  if (urlPath.startsWith('/genesis-ram/')) return path.join(root, urlPath.slice(1));
  if (urlPath.startsWith('/genesis-storage/')) return path.join(root, urlPath.slice(1));
  return null;
}

const tracker = await serveTracker();
const server = http.createServer((req, res) => {
  const file = fileFor(new URL(req.url, 'http://127.0.0.1').pathname);
  if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : 'text/javascript');
  res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({headless: true});
const pages = [];
try {
  async function openProvider(machine, region) {
    const page = await browser.newPage();
    pages.push(page);
    const url = origin + '/devices/provider.html?tracker=' + encodeURIComponent(tracker.wsUrl) +
      '&machine=' + encodeURIComponent(machine) + '&region=' + encodeURIComponent(region) + '&cpu=0';
    await page.goto(url);
    await page.waitForFunction(() => window.genesisProvider || window.genesisPeerError, null, {timeout: 10000});
    const error = await page.evaluate(() => window.genesisPeerError || null);
    if (error) throw Error(error);
    return page;
  }
  const providers = [];
  for (const [machine, region] of [['ram-west-a', 'west'], ['ram-west-b', 'west'], ['ram-west-c', 'west'], ['ram-east-a', 'east'], ['ram-east-b', 'east'], ['ram-east-spare', 'east']]) {
    providers.push(await openProvider(machine, region));
  }
  const guest = await browser.newPage();
  pages.push(guest);
  await guest.goto(origin + '/devices/guest.html');
  await guest.waitForFunction(() => typeof window.connectBrowserRam === 'function', null, {timeout: 10000});
  const proof = await guest.evaluate(async ({trackerUrl, pageBytes}) => {
    const swarm = await window.joinGenesisSwarm({
      trackerUrl,
      intervalMs: 1000,
      advertisement: {machineId: 'guest-host', region: 'west', cpu: true, ram: false, storage: false, latencyMs: 1, stability: 1, physical: false}
    });
    const fabric = await window.connectBrowserRam(swarm, {pageCount: 8, need: 5, timeoutMs: 20000});
    const page = new Uint8Array(pageBytes);
    for (let i = 0; i < page.length; i++) page[i] = (i * 17 + 9) & 255;
    await fabric.memory.commit(3, page);
    const before = await fabric.memory.fill(3);
    const lost = fabric.peers[0].id;
    fabric.peers[0].stop();
    const after = await fabric.memory.fill(3);
    const same = before.length === after.length && before.every((byte, index) => byte === after[index] && byte === page[index]);
    return {
      lost,
      same,
      replicas: fabric.memory.liveCount(),
      placement: fabric.placement,
      physicalNetworkPeers: fabric.physicalNetworkPeers,
      providers: fabric.peers.map(peer => peer.id)
    };
  }, {trackerUrl: tracker.wsUrl, pageBytes: PAGE});
  assert.equal(proof.same, true);
  assert.equal(proof.replicas, 4);
  assert.equal(proof.placement.master, null);
  assert.ok(proof.placement.ramRegions.includes('west') && proof.placement.ramRegions.includes('east'));
  assert.equal(proof.physicalNetworkPeers, false);
  assert.ok(tracker.peers((await import('./tracker.mjs')).swarmHash()).length >= 6);
  console.log('GENESIS_BROWSER_RAM_FAILOVER_PASSED', JSON.stringify(proof));
} finally {
  await browser.close();
  server.close();
  await tracker.close();
}
