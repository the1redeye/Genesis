// Local HTTPS front for the packed Genesis site. Safari needs a secure
// context before SharedArrayBuffer and the QEMU WASM runtime can start.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const pagesPort = Number(process.env.GENESIS_PAGES_PORT || 8788);
const httpsPort = Number(process.env.GENESIS_PAGES_HTTPS_PORT || 8443);
const certDir = process.env.GENESIS_LOCAL_CERT_DIR || path.join(os.homedir(), '.genesis-local', 'certs');
const keyPath = path.join(certDir, 'key.pem');
const certPath = path.join(certDir, 'cert.pem');

function lanAddresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if ((entry.family === 'IPv4' || entry.family === 4) && !entry.internal) found.push(entry.address);
    }
  }
  return found;
}

function ensureCert() {
  fs.mkdirSync(certDir, {recursive: true});
  if (fs.existsSync(keyPath) && fs.existsSync(certPath) && process.env.GENESIS_FORCE_CERT !== '1') return;
  const names = ['DNS:localhost', 'IP:127.0.0.1', ...lanAddresses().map(ip => 'IP:' + ip)];
  const result = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
    '-keyout', keyPath, '-out', certPath,
    '-subj', '/CN=genesis.local',
    '-addext', 'subjectAltName=' + names.join(',')
  ], {stdio: 'inherit'});
  if (result.status !== 0) throw Error('openssl could not create a local certificate');
}

function proxyHttp(req, res) {
  const upstream = http.request({
    host: '127.0.0.1',
    port: pagesPort,
    path: req.url,
    method: req.method,
    headers: req.headers
  }, incoming => {
    res.writeHead(incoming.statusCode || 502, incoming.headers);
    incoming.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end('pages server unavailable');
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const upstream = net.connect(pagesPort, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1]);
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
}

ensureCert();
const server = https.createServer({
  key: fs.readFileSync(keyPath),
  cert: fs.readFileSync(certPath)
}, proxyHttp);
server.on('upgrade', proxyUpgrade);
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(httpsPort, '0.0.0.0', resolve);
});

const hosts = ['127.0.0.1', ...lanAddresses()];
console.log('GENESIS_PAGES_HTTPS_READY', JSON.stringify({
  cert: certPath,
  urls: hosts.map(host => `https://${host}:${httpsPort}/smoke/index.html?guest=linux&providers=standalone`)
}));
