#!/usr/bin/env node
/**
 * COOP/COEP static server for Genesis smoke/pages (default :8788).
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const port = Number(process.env.GENESIS_PREVIEW_PORT || 8788);
const host = process.env.GENESIS_PREVIEW_HOST || '127.0.0.1';

const roots = [
  { urlPrefix: '/smoke/', dir: path.join(repoRoot, 'genesis-qemu', 'smoke') },
  { urlPrefix: '/pages/', dir: path.join(repoRoot, 'genesis-qemu', 'pages') },
  { urlPrefix: '/build-output/', dir: path.join(repoRoot, 'genesis-qemu', 'build-output') },
  { urlPrefix: '/', dir: path.join(repoRoot, 'genesis-qemu', 'pages') },
];

function send(res, code, body, type = 'text/plain') {
  res.writeHead(code, {
    'Content-Type': type,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${host}`);
  for (const { urlPrefix, dir } of roots) {
    if (urlPrefix !== '/' && !url.pathname.startsWith(urlPrefix)) continue;
    const rel = urlPrefix === '/' ? url.pathname : url.pathname.slice(urlPrefix.length);
    const safe = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '');
    const file = path.join(dir, safe === '/' || safe === '' ? 'index.html' : safe);
    if (!file.startsWith(dir)) return send(res, 403, 'Forbidden');
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        if (urlPrefix === '/' && url.pathname === '/') {
          const index = path.join(repoRoot, 'genesis-qemu', 'pages', 'index.html');
          return fs.readFile(index, (e, data) =>
            e ? send(res, 404, 'Not found') : send(res, 200, data, 'text/html'),
          );
        }
        return send(res, 404, 'Not found');
      }
      const ext = path.extname(file);
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
      fs.readFile(file, (e, data) => (e ? send(res, 500, 'Error') : send(res, 200, data, types[ext] || 'application/octet-stream')));
    });
    return;
  }
  send(res, 404, 'Not found');
});

server.listen(port, host, () => {
  console.log(`GENESIS_PREVIEW_LISTENING http://${host}:${port}/`);
});