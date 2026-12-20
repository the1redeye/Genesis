// Host-owned Linux guest. The viewer can close and reopen without stopping QEMU.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'build-output');
const types = {'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.wasm':'application/wasm','.iso':'application/octet-stream','.json':'application/json','.css':'text/css; charset=utf-8'};
const mounts = [
  ['/genesis-net/', path.join(root, '../genesis-net')],
  ['/genesis-rtc/', path.join(root, '../genesis-rtc')],
  ['/genesis-ram/', path.join(root, '../genesis-ram')],
  ['/genesis-cpu/', path.join(root, '../genesis-cpu')],
  ['/genesis-control/', path.join(root, '../genesis-control')],
  ['/genesis-storage/', path.join(root, '../genesis-storage')],
  ['/devices/', path.join(root, 'devices')],
  ['/smoke/', path.join(root, 'smoke')],
  ['/qemu/', path.join(output, 'qemu-web')],
  ['/fixtures/', path.join(output, 'smoke')],
  ['/vendor/xterm.js', path.join(root, 'node_modules/xterm/lib/xterm.js')],
  ['/vendor/xterm-pty.js', path.join(root, 'node_modules/xterm-pty/index.js')],
  ['/vendor/xterm.css', path.join(root, 'node_modules/xterm/css/xterm.css')]
];

function resolveFile(urlPath) {
  if (urlPath === '/' || urlPath === '/viewer') return path.join(__dirname, 'viewer.html');
  if (urlPath === '/owner') return path.join(__dirname, 'index.html');
  for (const [prefix, base] of mounts) {
    if (prefix.endsWith('/') ? urlPath.startsWith(prefix) : urlPath === prefix) {
      const file = prefix.endsWith('/') ? path.join(base, urlPath.slice(prefix.length)) : base;
      if (!file.startsWith(base) && prefix.endsWith('/')) return null;
      return file;
    }
  }
  return null;
}

async function main() {
  let report = {stage:'starting', heartbeatCount:0, serialTail:''};
  const server = http.createServer((req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (urlPath === '/owner/status') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(report));
    }
    if (urlPath === '/owner/action' && req.method === 'POST') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', async () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const allowed = ['dropRamCache', 'disconnectRam', 'replaceRam', 'disconnectCpu', 'replaceCpu', 'disconnectStorage', 'repairStorage'];
          if (!allowed.includes(body.action)) throw Error('Unknown hardware action');
          const result = await page.evaluate(async action => {
            if (!window.genesisHardware) throw Error('Guest hardware controls are not ready');
            await window.genesisHardware[action]();
            const live = window.genesisBootReport || {};
            return {stage: live.stage, heartbeatCount: live.heartbeatCount || 0, ramReplicasAfterLoss: live.ramReplicasAfterLoss ?? null, ramReplicasAfterRepair: live.ramReplicasAfterRepair ?? null, cpuOwnerAfterLoss: live.cpuOwnerAfterLoss || null, cpuReplicasAfterRepair: live.cpuReplicasAfterRepair ?? null, replicasAfterLoss: live.replicasAfterLoss ?? null, replicasAfterRepair: live.replicasAfterRepair ?? null, liveDiag: live.liveDiag || null};
          }, body.action);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result));
        } catch (error) {
          res.writeHead(400, {'Content-Type': 'application/json'});
          res.end(JSON.stringify({error: String(error.message || error)}));
        }
      });
      return;
    }
    const file = resolveFile(urlPath);
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); return res.end('missing');
    }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({headless:true});
  const page = await browser.newPage();
  const boot = page.goto(origin + '/owner?guest=linux&providers=in-process&fabric=cpu-ram&interactive=1', {waitUntil:'domcontentloaded'});
  const timer = setInterval(async () => {
    try {
      report = await page.evaluate(() => {
        const live = window.genesisBootReport || {};
        return {
          stage: live.stage || 'starting',
          heartbeatCount: live.heartbeatCount || 0,
          cpuGrants: live.cpuGrants || 0,
          ramFills: live.ramFills || 0,
          ramProviderFills: live.ramProviderFills || 0,
          ramCommits: live.ramCommits || 0,
          ramReplicas: live.ramReplicasAfterRepair ?? live.ramReplicasAfterLoss ?? null,
          reads: live.reads || 0,
          replicasAfterRepair: live.replicasAfterRepair ?? live.replicasBefore ?? null,
          liveDiag: live.liveDiag || null,
          serialTail: (live.serialTail || '').slice(-1200),
          fabricLog: (live.fabricLog || '').slice(-800),
          guestProof: live.guestProof || '',
          errors: live.errors || []
        };
      });
    } catch (error) {
      report = {...report, stage:'error', errors:[String(error.message || error)]};
    }
  }, 500);
  await boot;
  const shutdown = async () => {
    clearInterval(timer);
    await browser.close();
    server.close();
  };
  process.on('SIGTERM', () => { void shutdown(); });
  process.on('SIGINT', () => { void shutdown(); });
  console.log('GENESIS_OWNER_READY ' + origin + '/viewer');
}

main().catch(error => { console.error(error); process.exit(1); });
