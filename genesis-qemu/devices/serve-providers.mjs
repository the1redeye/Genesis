// Public join point for laptop and phone browsers.
// The tracker stays announced. A tunnel address is recorded, and a client
// claim is not treated as physical proof.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {serveTracker, swarmHash} from './tracker.mjs';
import {localAddresses, normalizeAddress} from './identity.mjs';

const devices = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(devices, '../..');
const port = Number(process.env.GENESIS_PROVIDER_PORT || 8790);
const host = process.env.GENESIS_PROVIDER_HOST || '127.0.0.1';

function fileFor(urlPath) {
  if (urlPath === '/' || urlPath === '/provider.html') return path.join(devices, 'provider.html');
  if (urlPath.startsWith('/devices/')) return path.join(devices, urlPath.slice('/devices/'.length));
  if (urlPath.startsWith('/genesis-ram/') || urlPath.startsWith('/genesis-storage/')) return path.join(root, urlPath.slice(1));
  return null;
}

const tracker = await serveTracker({host: '127.0.0.1'});
const joins = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://' + host);
  if (url.pathname === '/joins') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({joins, announced: tracker.peers(swarmHash()), physicalNetworkPeers: false}));
    return;
  }
  const file = fileFor(url.pathname);
  if (!file || !file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const forwarded = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
  joins.push({
    at: new Date().toISOString(),
    path: url.pathname,
    machine: url.searchParams.get('machine'),
    remote: normalizeAddress(String(forwarded || '')),
    local: localAddresses().has(normalizeAddress(String(req.socket.remoteAddress || '')))
  });
  res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(file).pipe(res);
});
server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(tracker.port, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1]);
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, host, resolve);
});
console.log('GENESIS_PROVIDER_JOIN_READY', JSON.stringify({
  url: 'http://' + host + ':' + port + '/devices/provider.html',
  tracker: 'ws://127.0.0.1:' + tracker.port,
  physicalNetworkPeers: false
}));
