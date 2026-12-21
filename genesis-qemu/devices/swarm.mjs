// Browser peer that stays announced on a WebTorrent-compatible tracker and
// opens a direct WebRTC data channel for Genesis advertisements.
import {createAdvertisement, readAdvertisement} from './advertise.mjs';

function iceServers() {
  const host = location.hostname;
  if (host === '127.0.0.1' || host === 'localhost') return [];
  return [{urls: 'stun:stun.l.google.com:19302'}, {urls: 'stun:stun.cloudflare.com:3478'}];
}

function swarmHash(name = 'genesis-hardware-v1') {
  // Browser peers use the same SHA-1 swarm id as the tracker helper.
  return crypto.subtle.digest('SHA-1', new TextEncoder().encode(name)).then(buffer =>
    [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join(''));
}
function createPeerId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return '-GE0001-' + [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function binaryInfoHash(hex) {
  return hex.match(/../g).map(byte => String.fromCharCode(parseInt(byte, 16))).join('');
}

export async function joinSwarm({trackerUrl, advertisement, infoHash, peerId = createPeerId(), intervalMs = 5000, serveRam = false, serveStorage = false} = {}) {
  infoHash = infoHash || await swarmHash();
  const ad = createAdvertisement({
    machineId: advertisement.machineId,
    region: advertisement.region,
    roles: {cpu: advertisement.cpu, ram: advertisement.ram, storage: advertisement.storage},
    latencyMs: advertisement.latencyMs,
    stability: advertisement.stability,
    physical: advertisement.physical === true
  });
  const socket = new WebSocket(trackerUrl);
  const peers = new Map();
  const seen = new Map();
  const pending = new Map();
  const ramStore = new Map();
  const storageStore = new Map();
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(Error('Tracker announce failed')));
  });
  function send(message) {
    socket.send(JSON.stringify({action: 'announce', info_hash: binaryInfoHash(infoHash), peer_id: peerId, numwant: 4, ...message}));
  }
  async function connectOffer(remoteId, offer, offerId) {
    const pc = new RTCPeerConnection({iceServers: iceServers()});
    pc.addEventListener('datachannel', event => {
      void bindChannel(event.channel, remoteId);
    });
    await pc.setRemoteDescription(offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await iceDone(pc);
    send({answer: pc.localDescription.toJSON(), to_peer_id: remoteId, offer_id: offerId});
  }
  async function bindChannel(channel, remoteId) {
    if (channel.label === 'genesis-ram' && serveRam) {
      const {bindRamProvider} = await import('./shard-link.mjs');
      bindRamProvider(channel, ramStore);
      return;
    }
    if (channel.label === 'genesis-storage' && serveStorage) {
      const {bindStorageProvider} = await import('./shard-link.mjs');
      bindStorageProvider(channel, storageStore);
      return;
    }
    bind(channel, remoteId);
  }
  function bind(channel, remoteId) {
    channel.addEventListener('open', () => channel.send(JSON.stringify(ad)));
    channel.addEventListener('message', event => {
      if (typeof event.data !== 'string') return;
      const remote = readAdvertisement(JSON.parse(event.data));
      peers.set(remoteId, remote);
    });
  }
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    for (const peer of message.peers || []) {
      if (peer?.peerId && peer.peerId !== peerId) seen.set(peer.peerId, peer);
    }
    if (message.offer && message.peer_id) void connectOffer(message.peer_id, message.offer, message.offer_id);
    if (message.answer && message.offer_id && pending.has(message.offer_id)) {
      const pendingOffer = pending.get(message.offer_id);
      pending.delete(message.offer_id);
      if (!pendingOffer.remoteId && message.peer_id && peers.has(pendingOffer.offerId)) {
        peers.set(message.peer_id, peers.get(pendingOffer.offerId));
        peers.delete(pendingOffer.offerId);
      }
      void pendingOffer.pc.setRemoteDescription(message.answer);
    }
  });
  async function offer(toPeerId, label = 'genesis-peer') {
    const pc = new RTCPeerConnection({iceServers: iceServers()});
    const channel = pc.createDataChannel(label);
    const offerId = createPeerId();
    if (label === 'genesis-peer') bind(channel, toPeerId || offerId);
    const local = await pc.createOffer();
    await pc.setLocalDescription(local);
    await iceDone(pc);
    pending.set(offerId, {pc, offerId, remoteId: toPeerId || null});
    send({offers: [{offer_id: offerId, offer: pc.localDescription.toJSON(), to_peer_id: toPeerId}]});
    if (label === 'genesis-peer') return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Provider channel did not open')), 10000);
      channel.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    });
    return channel;
  }
  send({});
  await offer();
  const timer = setInterval(() => send({}), intervalMs);
  return {
    peerId,
    advertisement: ad,
    peers: () => [...peers.values()],
    links: () => [...peers.entries()].map(([id, advertisement]) => ({peerId: id, advertisement})),
    seen: () => [...seen.values()],
    openRam: remoteId => offer(remoteId, 'genesis-ram'),
    openPeer: remoteId => offer(remoteId, 'genesis-peer'),
    close() {
      clearInterval(timer);
      socket.close();
    }
  };
}

function iceDone(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 2000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}
