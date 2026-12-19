// UDP announcements for CPU, RAM and storage providers.
// Discovery records the sender address. It does not mark a same-host sender physical.
import dgram from 'node:dgram';
import {machineIdentity, isPhysicalPeer} from './identity.mjs';

export const DISCOVERY_PORT = 47777;

export function announceProvider({role, port, bind = '0.0.0.0', intervalMs = 400} = {}) {
  const identity = machineIdentity();
  const socket = dgram.createSocket({type: 'udp4', reuseAddr: true});
  const payload = Buffer.from(JSON.stringify({
    genesis: 1, role, port, machineId: identity.machineId, bootId: identity.bootId, hostname: identity.hostname
  }));
  let timer;
  const ready = new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, bind, () => {
      socket.setBroadcast(true);
      const send = () => {
        socket.send(payload, DISCOVERY_PORT, '255.255.255.255');
        socket.send(payload, DISCOVERY_PORT, '127.0.0.1');
      };
      send();
      timer = setInterval(send, intervalMs);
      resolve();
    });
  });
  return {
    ready,
    close() {
      clearInterval(timer);
      socket.close();
    }
  };
}

export function listenForProviders({timeoutMs = 1500, port = DISCOVERY_PORT} = {}) {
  const found = new Map();
  const socket = dgram.createSocket({type: 'udp4', reuseAddr: true});
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const done = new Promise((resolve, reject) => {
    socket.once('error', error => { readyReject(error); reject(error); });
    socket.on('message', (message, remote) => {
      try {
        const body = JSON.parse(message.toString('utf8'));
        if (body?.genesis !== 1 || !body.role || !body.port) return;
        const key = remote.address + ':' + body.port + ':' + body.role;
        found.set(key, {
          role: body.role,
          port: body.port,
          address: remote.address,
          machineId: body.machineId,
          bootId: body.bootId,
          hostname: body.hostname,
          physical: isPhysicalPeer({remoteAddress: remote.address, machineId: body.machineId})
        });
      } catch {}
    });
    socket.bind(port, '0.0.0.0', () => {
      readyResolve();
      setTimeout(() => {
        socket.close();
        resolve([...found.values()]);
      }, timeoutMs);
    });
  });
  done.ready = ready;
  return done;
}
