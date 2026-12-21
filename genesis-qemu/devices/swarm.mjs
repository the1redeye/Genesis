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

export async function joinSwarm({trackerUrl, advertisement, infoHash, peerId = createPeerId(), intervalMs = 5000, serveRam = false, serveStorage = false, enrollKey = ''} = {}) {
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
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(Error('Tracker announce failed')));
  });
  const peers = new Map();
  const seen = new Map();
  const pending = new Map();
  const answering = new Map();
  const ramStore = new Map();
  const storageStore = new Map();
  const shardLink = (serveRam || serveStorage) ? await import('./shard-link.mjs') : null;
  function trickle(pc, remoteId, offerId) {
    pc.addEventListener('icecandidate', event => {
      if (!event.candidate || !remoteId) return;
      send({candidate: event.candidate.toJSON(), to_peer_id: remoteId, offer_id: offerId});
    });
  }
  async function addCandidate(pc, candidate) {
    if (!pc || !candidate) return;
    try { await pc.addIceCandidate(candidate); } catch {}
  }
  await opened;
  function send(message) {
    socket.send(JSON.stringify({action: 'announce', info_hash: binaryInfoHash(infoHash), peer_id: peerId, numwant: 4, ...message}));
  }
  async function connectOffer(remoteId, offer, offerId) {
    const pc = new RTCPeerConnection({iceServers: iceServers()});
    answering.set(offerId, pc);
    trickle(pc, remoteId, offerId);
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
      if (enrollKey && !enrolled.has(remoteId)) { channel.close(); return; }
      shardLink.bindRamProvider(channel, ramStore);
      return;
    }
    if (channel.label === 'genesis-storage' && serveStorage) {
      if (enrollKey && !enrolled.has(remoteId)) { channel.close(); return; }
      shardLink.bindStorageProvider(channel, storageStore);
      return;
    }
    bind(channel, remoteId);
  }
  const enrolled = new Set();
  const channels = new Map();
  function currentPeerId(channel, fallback) {
    for (const [id, item] of channels) if (item === channel) return id;
    return fallback;
  }
  function bind(channel, remoteId) {
    channels.set(remoteId, channel);
    channel.addEventListener('open', () => channel.send(JSON.stringify(ad)));
    channel.addEventListener('message', event => {
      if (typeof event.data !== 'string') return;
      let body;
      try { body = JSON.parse(event.data); } catch { return; }
      const peerId = currentPeerId(channel, remoteId);
      if (body && Object.prototype.hasOwnProperty.call(body, 'genesisEnroll')) {
        const accepted = !enrollKey || body.genesisEnroll === enrollKey;
        if (accepted) enrolled.add(peerId);
        channel.send(JSON.stringify({genesis: 1, genesisEnrolled: accepted, machineId: ad.machineId}));
        return;
      }
      if (body && Object.prototype.hasOwnProperty.call(body, 'genesisEnrolled')) return;
      peers.set(peerId, readAdvertisement(body));
    });
  }
  const opening = new Set();
  function ensureLinks() {
    for (const peer of seen.values()) {
      if (!peer?.peerId || peer.peerId === peerId || peers.has(peer.peerId) || opening.has(peer.peerId)) continue;
      opening.add(peer.peerId);
      void offer(peer.peerId).catch(() => {}).finally(() => opening.delete(peer.peerId));
    }
  }
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    for (const peer of message.peers || []) {
      if (peer?.peerId && peer.peerId !== peerId) seen.set(peer.peerId, peer);
    }
    ensureLinks();
    if (message.offer && message.peer_id) void connectOffer(message.peer_id, message.offer, message.offer_id);
    if (message.answer && message.offer_id && pending.has(message.offer_id)) {
      const pendingOffer = pending.get(message.offer_id);
      if (!pendingOffer.remoteId && message.peer_id && peers.has(pendingOffer.offerId)) {
        peers.set(message.peer_id, peers.get(pendingOffer.offerId));
        peers.delete(pendingOffer.offerId);
      }
      if (message.peer_id) {
        const previousId = pendingOffer.remoteId || message.offer_id;
        pendingOffer.remoteId = message.peer_id;
        if (previousId !== message.peer_id) {
          if (channels.has(previousId)) {
            channels.set(message.peer_id, channels.get(previousId));
            channels.delete(previousId);
          }
          if (enrolled.has(previousId)) {
            enrolled.add(message.peer_id);
            enrolled.delete(previousId);
          }
        }
        for (const candidate of pendingOffer.queued || []) {
          send({candidate, to_peer_id: message.peer_id, offer_id: message.offer_id});
        }
        pendingOffer.queued = [];
      }
      void pendingOffer.pc.setRemoteDescription(message.answer);
    }
    if (message.candidate && message.offer_id) {
      const pendingOffer = pending.get(message.offer_id);
      void addCandidate(pendingOffer?.pc || answering.get(message.offer_id), message.candidate);
    }
  });
  async function offer(toPeerId, label = 'genesis-peer') {
    const pc = new RTCPeerConnection({iceServers: iceServers()});
    const channel = pc.createDataChannel(label);
    const offerId = createPeerId();
    if (label === 'genesis-peer') bind(channel, toPeerId || offerId);
    const local = await pc.createOffer();
    const queued = [];
    pending.set(offerId, {pc, offerId, remoteId: toPeerId || null, queued});
    pc.addEventListener('icecandidate', event => {
      if (!event.candidate) return;
      const remoteId = pending.get(offerId)?.remoteId;
      if (remoteId) send({candidate: event.candidate.toJSON(), to_peer_id: remoteId, offer_id: offerId});
      else queued.push(event.candidate.toJSON());
    });
    await pc.setLocalDescription(local);
    await iceDone(pc);
    send({offers: [{offer_id: offerId, offer: pc.localDescription.toJSON(), to_peer_id: toPeerId}]});
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Provider channel did not open')), 20000);
      channel.addEventListener('open', () => { clearTimeout(timer); resolve(); });
    });
    if (label === 'genesis-peer') return;
    return channel;
  }
  send({});
  // Announce as soon as the tracker is up. The first peer channel can take
  // several seconds on a phone, and a missed peer must not block joining.
  void offer().catch(() => {});
  const timer = setInterval(() => send({}), intervalMs);
  return {
    peerId,
    advertisement: ad,
    peers: () => [...peers.values()],
    links: () => [...peers.entries()].map(([id, advertisement]) => ({peerId: id, advertisement, channel: channels.get(id)})),
    seen: () => [...seen.values()],
    openRam: remoteId => offer(remoteId, 'genesis-ram'),
    openStorage: remoteId => offer(remoteId, 'genesis-storage'),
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
    const timer = setTimeout(resolve, 8000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}
