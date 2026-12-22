// Enrollment directory for independent CPU, RAM and storage providers.
// A device is physical only when it connects from another machine.
// Local test clients are recorded as simulated and are not physical proof.
// The client cannot mark itself physical.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {isPhysicalPeer, machineIdentity} from './identity.mjs';

const roles = new Set(['cpu', 'ram', 'storage']);

export function createEnrollment({origin, staleMs = 5000} = {}) {
  const devices = new Map();
  const local = machineIdentity();
  function list() {
    const now = Date.now();
    return [...devices.values()].map(device => ({
      id: device.id,
      role: device.role,
      label: device.label,
      physical: device.physical,
      online: device.online && now - device.lastSeen <= staleMs,
      lastSeen: device.lastSeen,
      machineId: device.machineId,
      address: device.address,
      origin: device.origin
    }));
  }
  function enroll({role, label, machineId, address, origin}) {
    if (!roles.has(role)) throw Error('Provider role must be cpu, ram or storage');
    if (typeof label !== 'string' || !label || label.length > 80) throw Error('Provider label required');
    if (origin != null && origin !== '' && !/^https?:\/\/[^/\s]+$/.test(origin)) throw Error('Provider origin must be an http or https origin');
    const id = randomBytes(8).toString('hex');
    const token = randomBytes(16).toString('hex');
    const physical = isPhysicalPeer({remoteAddress: address, machineId}, local);
    devices.set(id, {id, token, role, label, physical, online: true, lastSeen: Date.now(), machineId: machineId || null, address: address || null, origin: origin || null});
    return {id, token, role, physical};
  }
  function expire() {
    const now = Date.now();
    for (const device of devices.values()) {
      if (device.online && now - device.lastSeen > staleMs) device.online = false;
    }
    return list();
  }
  function heartbeat(id, token) {
    const device = devices.get(id);
    if (!device || device.token !== token) throw Error('Unknown provider');
    device.online = true;
    device.lastSeen = Date.now();
    return {id, online: true};
  }
  function replace(id, token, next) {
    const device = devices.get(id);
    if (!device || device.token !== token) throw Error('Unknown provider');
    device.online = false;
    const enrolled = enroll({role: device.role, label: next.label || device.label, machineId: next.machineId, address: next.address, origin: next.origin});
    return {replaced: id, ...enrolled};
  }
  return {enroll, heartbeat, replace, list, expire, origin};
}

export function serveEnrollment(enrollment, port = 0, host = '127.0.0.1', token = '') {
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    const send = (code, body) => { res.writeHead(code); res.end(JSON.stringify(body)); };
    try {
      if (token && req.headers.authorization !== 'Bearer ' + token) return send(401, {error: 'Unauthorized'});
      if (req.method === 'GET' && req.url === '/v1/providers') {
        enrollment.expire();
        return send(200, {providers: enrollment.list(), physicalNetworkPeers: enrollment.list().some(p => p.physical && p.online)});
      }
      if (req.method !== 'POST') return send(404, {error: 'Not found'});
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (req.url === '/v1/providers') return send(201, enrollment.enroll({...body, address: req.socket.remoteAddress}));
      if (req.url === '/v1/heartbeat') return send(200, enrollment.heartbeat(body.id, body.token));
      if (req.url === '/v1/replace') return send(200, enrollment.replace(body.id, body.token, {...body, address: req.socket.remoteAddress}));
      return send(404, {error: 'Not found'});
    } catch (error) {
      send(400, {error: String(error.message || error)});
    }
  });
  return new Promise(resolve => server.listen(port, host, () => resolve({server, host, port: server.address().port})));
}
