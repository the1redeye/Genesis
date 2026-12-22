// Independent CPU, RAM or storage provider process.
// Bind a non-loopback address when another device must reach this provider.
// Same-host processes are not physical distribution.
import http from 'node:http';
import {createHash, timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {machineIdentity} from './identity.mjs';

const roles = new Set(['cpu', 'ram', 'storage']);

function authorized(header, token) {
  const got = Buffer.from(header || '');
  const want = Buffer.from('Bearer ' + token);
  return got.length === want.length && timingSafeEqual(got, want);
}

export function startAgent({role, token, bind = '127.0.0.1', port = 0, allowedOrigin = process.env.GENESIS_PROVIDER_ORIGIN || ''} = {}) {
  if (!roles.has(role)) throw Error('Provider role must be cpu, ram or storage');
  if (typeof token !== 'string' || token.length < 32) throw Error('Provider token required');
  const identity = machineIdentity();
  const ram = new Map();
  const storage = new Map();
  let checkpoint = null;
  let checkpointEpoch = 0;
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, {'Content-Type': type, 'Cache-Control': 'no-store'});
      res.end(body);
    };
    try {
      const origin = req.headers.origin;
      if (origin && allowedOrigin && origin === allowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
        res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-genesis-cpu-epoch');
        res.setHeader('Access-Control-Expose-Headers', 'x-genesis-cpu-epoch');
        res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Vary', 'Origin');
      } else if (origin) {
        return send(403, JSON.stringify({error: 'Origin not allowed'}));
      }
      if (req.method === 'OPTIONS') return send(204, '');
      if (req.method === 'GET' && req.url === '/v1/hello') {
        return send(200, JSON.stringify({role, ...identity, pid: process.pid}));
      }
      if (!authorized(req.headers.authorization, token)) return send(401, JSON.stringify({error: 'Unauthorized'}));
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) return send(413, JSON.stringify({error: 'Too large'}));
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (role === 'ram' && req.url.startsWith('/v1/ram/')) {
        const page = Number(req.url.slice('/v1/ram/'.length));
        if (!Number.isInteger(page) || page < 0) return send(400, JSON.stringify({error: 'Bad page'}));
        if (req.method === 'PUT') {
          if (body.length < 1 || body.length > 4096) return send(400, JSON.stringify({error: 'Bad shard'}));
          ram.set(page, Buffer.from(body));
          return send(204, '');
        }
        if (req.method === 'GET') {
          const shard = ram.get(page);
          if (!shard) return send(404, JSON.stringify({error: 'Missing shard'}));
          return send(200, shard, 'application/octet-stream');
        }
      }
      if (role === 'storage' && req.url.startsWith('/v1/storage/')) {
        const hash = req.url.slice('/v1/storage/'.length);
        if (!/^[a-f0-9]{64}$/.test(hash)) return send(400, JSON.stringify({error: 'Bad object'}));
        if (req.method === 'PUT') {
          const digest = createHash('sha256').update(body).digest('hex');
          if (digest !== hash) return send(422, JSON.stringify({error: 'Digest mismatch'}));
          storage.set(hash, Buffer.from(body));
          return send(204, '');
        }
        if (req.method === 'GET') {
          const object = storage.get(hash);
          if (!object) return send(404, JSON.stringify({error: 'Missing object'}));
          return send(200, object, 'application/octet-stream');
        }
      }
      if (role === 'cpu' && req.url === '/v1/cpu/checkpoint') {
        if (req.method === 'PUT') {
          if (body.length < 1 || body.length > 65536) return send(400, JSON.stringify({error: 'Bad checkpoint'}));
          const epochHeader = req.headers['x-genesis-cpu-epoch'];
          const nextEpoch = epochHeader == null || epochHeader === '' ? checkpointEpoch + 1 : Number(epochHeader);
          if (!Number.isSafeInteger(nextEpoch) || nextEpoch < 1) return send(400, JSON.stringify({error: 'Bad CPU epoch'}));
          checkpoint = Buffer.from(body);
          checkpointEpoch = nextEpoch;
          res.setHeader('X-Genesis-CPU-Epoch', String(checkpointEpoch));
          return send(204, '');
        }
        if (req.method === 'GET') {
          if (!checkpoint) return send(404, JSON.stringify({error: 'No checkpoint'}));
          res.setHeader('X-Genesis-CPU-Epoch', String(checkpointEpoch));
          return send(200, checkpoint, 'application/octet-stream');
        }
      }
      if (role === 'cpu' && req.method === 'POST' && req.url === '/v1/cpu/execute') {
        return send(409, JSON.stringify({
          error: 'Remote CPU execution requires a QEMU provider on that device',
          executed: false,
          translationBlocks: 0
        }));
      }
      return send(404, JSON.stringify({error: 'Not found'}));
    } catch (error) {
      send(500, JSON.stringify({error: String(error.message || error)}));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bind, () => resolve({
      server,
      role,
      bind,
      port: server.address().port,
      origin: 'http://' + bind + ':' + server.address().port,
      identity,
      close: () => new Promise(done => server.close(done))
    }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = name => {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : undefined;
  };
  const agent = await startAgent({
    role: arg('--role'),
    token: process.env.GENESIS_PROVIDER_TOKEN,
    bind: arg('--bind') || '0.0.0.0',
    port: Number(arg('--port') || 0)
  });
  console.log('GENESIS_PROVIDER_AGENT', JSON.stringify({
    role: agent.role, origin: agent.origin, port: agent.port, machineId: agent.identity.machineId, pid: process.pid
  }));
}
