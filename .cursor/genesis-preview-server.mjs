#!/usr/bin/env node
/**
 * COOP/COEP static server for Genesis phone UI + smoke console (default :8788).
 * Routes match genesis-qemu/smoke/browser-test.cjs so links and boot scripts resolve.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const qemuRoot = path.join(repoRoot, 'genesis-qemu');
const output = path.join(qemuRoot, 'build-output');
const port = Number(process.env.GENESIS_PREVIEW_PORT || 8788);
const host = process.env.GENESIS_PREVIEW_HOST || '127.0.0.1';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.iso': 'application/octet-stream',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
};

const mappings = {
  '/genesis-net/': path.join(repoRoot, 'genesis-net'),
  '/genesis-rtc/': path.join(repoRoot, 'genesis-rtc'),
  '/genesis-ram/': path.join(repoRoot, 'genesis-ram'),
  '/genesis-cpu/': path.join(repoRoot, 'genesis-cpu'),
  '/genesis-control/': path.join(repoRoot, 'genesis-control'),
  '/genesis-storage/': path.join(repoRoot, 'genesis-storage'),
  '/smoke/': path.join(qemuRoot, 'smoke'),
  '/pages/': path.join(qemuRoot, 'pages'),
  '/qemu/': path.join(output, 'qemu-web'),
  '/fixtures/': path.join(output, 'smoke'),
  '/fixtures-writable/': path.join(output, 'writable'),
};

function vendorFiles() {
  const req = createRequire(path.join(qemuRoot, 'package.json'));
  return {
    '/vendor/xterm.js': req.resolve('xterm'),
    '/vendor/xterm-pty.js': req.resolve('xterm-pty'),
    '/vendor/xterm.css': path.join(qemuRoot, 'node_modules/xterm/css/xterm.css'),
  };
}

const PREVIEW_BUILD = '2025-12-22-inject';

function isoHeaders(res, ext) {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Genesis-Preview', PREVIEW_BUILD);
  if (ext) res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
}

function readiness() {
  const qemuJs = path.join(output, 'qemu-web', 'out.js');
  const iso = path.join(output, 'smoke', 'genesis-linux.iso');
  let vendorOk = false;
  try {
    const v = vendorFiles();
    vendorOk = Object.values(v).every((f) => fs.existsSync(f));
  } catch {
    vendorOk = false;
  }
  const qemuOk = fs.existsSync(qemuJs);
  const fixturesOk = fs.existsSync(iso);
  const smokeReady = vendorOk && qemuOk && fixturesOk;
  return {
    smokeReady,
    vendorOk,
    qemuOk,
    fixturesOk,
    qemuJs,
    iso,
    hint: smokeReady
      ? 'Open a green link; wait for Stage=running before hardware buttons unlock.'
      : !vendorOk
        ? 'Run: cd genesis-qemu && npm.cmd install --no-save playwright xterm xterm-pty (or Setup-Genesis.bat)'
        : !qemuOk || !fixturesOk
          ? 'QEMU WASM not built yet. Git Bash: cd genesis-qemu && bash build-qemu.sh (Docker, large build on D:)'
          : null,
  };
}

function sendJson(res, code, body) {
  isoHeaders(res, '.json');
  res.writeHead(code);
  res.end(JSON.stringify(body, null, 2));
}

function resolvePath(pathname) {
  if (pathname === '/' || pathname === '') {
    return path.join(qemuRoot, 'pages', 'index.html');
  }
  let vendors;
  try {
    vendors = vendorFiles();
  } catch {
    vendors = {};
  }
  if (Object.hasOwn(vendors, pathname)) {
    const file = vendors[pathname];
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    return null;
  }
  const prefix = Object.keys(mappings)
    .sort((a, b) => b.length - a.length)
    .find((p) => pathname.startsWith(p));
  if (!prefix) return null;
  const base = mappings[prefix];
  const file = path.resolve(base, pathname.slice(prefix.length));
  const baseWithSep = base.endsWith(path.sep) ? base : base + path.sep;
  if (!file.startsWith(baseWithSep) && file !== base) return null;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  return file;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${host}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/genesis-preview-status.json' && req.method === 'GET') {
    return sendJson(res, 200, readiness());
  }
  if (pathname === '/genesis-preview-health' && req.method === 'GET') {
    isoHeaders(res, '.txt');
    res.writeHead(200);
    res.end(`ok ${PREVIEW_BUILD}\n`);
    return;
  }

  const file = resolvePath(pathname);
  if (!file) {
    isoHeaders(res);
    res.writeHead(404);
    res.end('not found');
    return;
  }

  const indexPath = path.join(qemuRoot, 'pages', 'index.html');
  if (file === indexPath) {
    let html = fs.readFileSync(file, 'utf8');
    const inject = `<script>window.__GENESIS_PREVIEW_STATUS__=${JSON.stringify(readiness())};</script>`;
    html = html.includes('<!--GENESIS_PREVIEW_STATUS_INJECT-->')
      ? html.replace('<!--GENESIS_PREVIEW_STATUS_INJECT-->', inject)
      : inject + html;
    isoHeaders(res, '.html');
    res.setHeader('Content-Length', Buffer.byteLength(html, 'utf8'));
    res.end(html);
    return;
  }

  isoHeaders(res, path.extname(file));
  const st = fs.statSync(file);
  res.setHeader('Content-Length', st.size);
  fs.createReadStream(file).pipe(res);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${port} is already in use on ${host}.`);
    console.error('Another Genesis preview may still be running (leave one window open),');
    console.error('or another app took the port. On Windows: run Stop-Genesis-Preview.bat');
    console.error('from the repo root, then Start-Preview.bat again.\n');
    process.exit(1);
  }
  throw err;
});

server.listen(port, host, () => {
  const r = readiness();
  console.log(`GENESIS_PREVIEW_LISTENING http://${host}:${port}/`);
  console.log(`  Health: http://127.0.0.1:${port}/genesis-preview-health`);
  if (!r.smokeReady) console.warn('GENESIS_PREVIEW_INCOMPLETE:', r.hint);
});