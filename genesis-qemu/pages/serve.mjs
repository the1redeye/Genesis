// Serve the packed Genesis browser deployment with the isolation headers
// Safari needs, and with the hardware tracker on the same origin.
import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {serveTracker} from '../devices/tracker.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../build-output/pages');
const port = Number(process.env.GENESIS_PAGES_PORT || 8788);
const host = process.env.GENESIS_PAGES_HOST || '127.0.0.1';
const types = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.iso': 'application/octet-stream'
};

const tracker = await serveTracker({host: '127.0.0.1'});
const server = http.createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  const pathname = decodeURIComponent(new URL(req.url, 'http://' + host).pathname);
  const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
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
console.log('GENESIS_PAGES_READY', JSON.stringify({
  url: 'http://' + host + ':' + port + '/',
  standalone: 'http://' + host + ':' + port + '/smoke/index.html?guest=linux&providers=standalone'
}));
