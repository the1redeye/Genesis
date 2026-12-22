// WebTorrent-compatible tracker announces for Genesis peers.
// HTTP /announce returns a compact peer list. The WebSocket endpoint relays
// WebRTC offers and answers. Peers must keep announcing to stay visible.
import {createServer} from 'node:http';
import {createHash, randomBytes} from 'node:crypto';

const MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function acceptKey(key) {
  return createHash('sha1').update(key + MAGIC).digest('base64');
}

function encodeFrame(text) {
  const payload = Buffer.from(text);
  const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255]);
  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset] & 0x0f;
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    let length = buffer[offset + 1] & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    }
    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + length > buffer.length) break;
    const mask = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskBytes;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    messages.push({opcode, payload});
    offset = cursor + length;
  }
  return {messages, rest: buffer.subarray(offset)};
}

function compactPeers(peers) {
  const chunks = [];
  for (const peer of peers) {
    const parts = peer.host.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) continue;
    const row = Buffer.alloc(6);
    parts.forEach((n, i) => { row[i] = n; });
    row.writeUInt16BE(peer.port, 4);
    chunks.push(row);
  }
  return Buffer.concat(chunks);
}

function bencode(value) {
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from(String(value.length) + ':'), value]);
  if (typeof value === 'string') return bencode(Buffer.from(value));
  if (typeof value === 'number') return Buffer.from('i' + value + 'e');
  if (Array.isArray(value)) return Buffer.concat([Buffer.from('l'), ...value.map(bencode), Buffer.from('e')]);
  const keys = Object.keys(value).sort();
  return Buffer.concat([Buffer.from('d'), ...keys.flatMap(key => [bencode(key), bencode(value[key])]), Buffer.from('e')]);
}

export function swarmHash(name = 'genesis-hardware-v1') {
  return createHash('sha1').update(name).digest('hex');
}

export function createPeerId() {
  return '-GE0001-' + randomBytes(6).toString('hex');
}

export function normalizeInfoHash(value) {
  if (typeof value !== 'string') return '';
  if (/^[a-f0-9]{40}$/i.test(value)) return value.toLowerCase();
  if (value.length === 20) return Buffer.from(value, 'latin1').toString('hex');
  return '';
}

export function binaryInfoHash(hex) {
  return Buffer.from(hex, 'hex').toString('latin1');
}

export async function serveTracker({port = 0, host = '127.0.0.1', staleMs = 30000} = {}) {
  const swarms = new Map();
  const sockets = new Map();
  function swarm(infoHash) {
    if (!swarms.has(infoHash)) swarms.set(infoHash, new Map());
    return swarms.get(infoHash);
  }
  function touch(infoHash, peer) {
    const table = swarm(infoHash);
    table.set(peer.peerId, {...peer, seen: Date.now()});
  }
  function live(infoHash) {
    const now = Date.now();
    return [...swarm(infoHash).values()].filter(peer => now - peer.seen <= staleMs);
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://' + host);
    if (url.pathname !== '/announce') {
      res.writeHead(404);
      res.end();
      return;
    }
    const infoHash = normalizeInfoHash(url.searchParams.get('info_hash') || '');
    const peerId = url.searchParams.get('peer_id') || '';
    const peerPort = Number(url.searchParams.get('port') || 0);
    if (!infoHash || peerId.length !== 20 || !Number.isInteger(peerPort) || peerPort < 1) {
      res.writeHead(400);
      res.end(bencode({failure: 'bad announce'}));
      return;
    }
    touch(infoHash, {peerId, host: req.socket.remoteAddress === '::1' ? '127.0.0.1' : req.socket.remoteAddress, port: peerPort});
    const peers = live(infoHash).filter(peer => peer.peerId !== peerId);
    const body = bencode({interval: 15, peers: compactPeers(peers)});
    res.writeHead(200, {'Content-Type': 'text/plain', 'Content-Length': body.length});
    res.end(body);
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acceptKey(key) + '\r\n\r\n');
    let pending = Buffer.alloc(0);
    let peerId = null;
    let infoHash = null;
    sockets.set(socket, {send(message) { if (!socket.destroyed) socket.write(encodeFrame(JSON.stringify(message))); }});
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeFrames(pending);
      pending = decoded.rest;
      for (const frame of decoded.messages) {
        if (frame.opcode === 8) {
          socket.end();
          continue;
        }
        if (frame.opcode !== 1) continue;
        let message;
        try { message = JSON.parse(frame.payload.toString('utf8')); } catch { continue; }
        if (message.action !== 'announce' || typeof message.info_hash !== 'string' || typeof message.peer_id !== 'string') continue;
        infoHash = normalizeInfoHash(message.info_hash);
        peerId = message.peer_id;
        if (!infoHash || peerId.length !== 20) continue;
        touch(infoHash, {peerId, host: req.socket.remoteAddress, port: Number(message.port) || 0, socket});
        const targets = live(infoHash).filter(peer => peer.peerId !== peerId && peer.socket && peer.socket !== socket);
        sockets.get(socket)?.send({
          action: 'announce',
          info_hash: infoHash,
          peer_id: peerId,
          peers: targets.map(peer => ({peerId: peer.peerId, host: peer.host}))
        });
        for (const offer of message.offers || []) {
          const target = offer.to_peer_id
            ? targets.find(peer => peer.peerId === offer.to_peer_id)
            : targets.shift();
          if (!target) continue;
          sockets.get(target.socket)?.send({
            action: 'announce',
            info_hash: infoHash,
            peer_id: peerId,
            offer: offer.offer,
            offer_id: offer.offer_id
          });
        }
        if (message.answer && message.to_peer_id) {
          const target = live(infoHash).find(peer => peer.peerId === message.to_peer_id);
          if (target?.socket) sockets.get(target.socket)?.send({
            action: 'announce',
            info_hash: infoHash,
            peer_id: peerId,
            answer: message.answer,
            offer_id: message.offer_id
          });
        }
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      if (infoHash && peerId) swarm(infoHash).delete(peerId);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    host,
    port: address.port,
    httpUrl: 'http://' + host + ':' + address.port + '/announce',
    wsUrl: 'ws://' + host + ':' + address.port,
    peers(infoHash) { return live(infoHash).map(peer => ({peerId: peer.peerId, host: peer.host, port: peer.port})); },
    close() { return new Promise(resolve => server.close(resolve)); }
  };
}
