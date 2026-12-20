// Tracker announce, direct WebRTC advertisements, and locality placement.
// Same-host peers stay non-physical.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {serveTracker, swarmHash} from './tracker.mjs';
import {createAdvertisement} from './advertise.mjs';
import {placeHardware} from './placement.mjs';

const require = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'));
const {chromium} = require('playwright');
const root = path.dirname(fileURLToPath(import.meta.url));
const files = new Map(['peer.html', 'swarm.mjs', 'advertise.mjs', 'tracker.mjs'].map(name => ['/' + name, path.join(root, name)]));

const tracker = await serveTracker();
const server = http.createServer((req, res) => {
  const file = files.get(req.url);
  if (!file) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', req.url.endsWith('.html') ? 'text/html' : 'text/javascript');
  res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({headless: true});
try {
  const laptop = createAdvertisement({
    machineId: 'laptop-sim', region: 'west', roles: {cpu: true, ram: true, storage: true}, latencyMs: 4, stability: 0.98, physical: false
  });
  const phone = createAdvertisement({
    machineId: 'phone-sim', region: 'west', roles: {cpu: false, ram: true, storage: true}, latencyMs: 18, stability: 0.9, physical: false
  });
  const remote = createAdvertisement({
    machineId: 'region-sim', region: 'east', roles: {cpu: true, ram: true, storage: true}, latencyMs: 40, stability: 0.95, physical: false
  });
  async function openPeer(advertisement) {
    const page = await browser.newPage();
    await page.goto(origin + '/peer.html');
    await page.waitForFunction(() => typeof window.joinGenesisSwarm === 'function', null, {timeout: 10000}).catch(async error => {
      const detail = await page.evaluate(() => window.genesisPeerError || document.body.innerText);
      throw Error(String(detail || error));
    });
    await page.evaluate(async ({trackerUrl, advertisement}) => {
      window.genesisPeer = await window.joinGenesisSwarm({trackerUrl, advertisement, intervalMs: 1000});
    }, {trackerUrl: tracker.wsUrl, advertisement});
    return page;
  }
  const first = await openPeer(laptop);
  const second = await openPeer(phone);
  await first.waitForFunction(() => window.genesisPeer.peers().length >= 1, null, {timeout: 15000});
  await second.waitForFunction(() => window.genesisPeer.peers().length >= 1, null, {timeout: 15000});
  const seen = await first.evaluate(() => window.genesisPeer.peers());
  assert.equal(seen.some(peer => peer.machineId === 'phone-sim' && peer.ram && peer.storage && peer.latencyMs === 18 && peer.stability === 0.9), true);
  const newcomer = await openPeer(remote);
  await newcomer.waitForFunction(() => window.genesisPeer.peers().length >= 1, null, {timeout: 15000});
  const announced = tracker.peers(swarmHash());
  assert.ok(announced.length >= 3);
  const httpAnnounce = await fetch(tracker.httpUrl + '?info_hash=' + swarmHash() + '&peer_id=-GE0001-httptest1234&port=6881&uploaded=0&downloaded=0&left=0&compact=1');
  assert.equal(httpAnnounce.ok, true);
  const placement = placeHardware([laptop, phone, remote], {ram: ['laptop-sim'], storage: ['laptop-sim']});
  assert.equal(placement.cpu, 'laptop-sim');
  assert.equal(placement.master, null);
  assert.ok(placement.ramRegions.includes('west') && placement.ramRegions.includes('east'));
  assert.ok(placement.storageRegions.includes('west') && placement.storageRegions.includes('east'));
  assert.equal([laptop, phone, remote].every(peer => peer.physical === false), true);
  console.log('GENESIS_PEER_DISCOVERY_PASSED', JSON.stringify({
    announced: announced.length,
    cpu: placement.cpu,
    ramRegions: placement.ramRegions,
    storageRegions: placement.storageRegions,
    physicalNetworkPeers: false
  }));
  await first.evaluate(() => window.genesisPeer.close());
  await second.evaluate(() => window.genesisPeer.close());
  await newcomer.evaluate(() => window.genesisPeer.close());
} finally {
  await browser.close();
  server.close();
  await tracker.close();
}
