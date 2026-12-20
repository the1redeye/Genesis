// Browser peer that stays announced on a WebTorrent-compatible tracker and
// opens a direct WebRTC data channel for Genesis advertisements.
import {createAdvertisement, readAdvertisement} from './advertise.mjs';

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

export async function joinSwarm({trackerUrl, advertisement, infoHash, peerId = createPeerId(), intervalMs = 5000} = {}) {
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
  const pending = new Map();
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', () => reject(Error('Tracker announce failed')));
  });
  function send(message) {
    socket.send(JSON.stringify({action: 'announce', info_hash: binaryInfoHash(infoHash), peer_id: peerId, numwant: 4, ...message}));
  }
  async function connectOffer(remoteId, offer, offerId) {
    const pc = new RTCPeerConnection({iceServers: []});
    pc.addEventListener('datachannel', event => bind(event.channel, remoteId));
    await pc.setRemoteDescription(offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await iceDone(pc);
    send({answer: pc.localDescription.toJSON(), to_peer_id: remoteId, offer_id: offerId});
  }
  function bind(channel, remoteId) {
    channel.addEventListener('open', () => channel.send(JSON.stringify(ad)));
    channel.addEventListener('message', event => {
      const remote = readAdvertisement(JSON.parse(event.data));
      peers.set(remoteId, remote);
    });
  }
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.offer && message.peer_id) void connectOffer(message.peer_id, message.offer, message.offer_id);
    if (message.answer && message.offer_id && pending.has(message.offer_id)) {
      const pc = pending.get(message.offer_id);
      pending.delete(message.offer_id);
      void pc.setRemoteDescription(message.answer);
    }
  });
  async function offer() {
    const pc = new RTCPeerConnection({iceServers: []});
    const channel = pc.createDataChannel('genesis-peer');
    const offerId = createPeerId();
    bind(channel, offerId);
    const local = await pc.createOffer();
    await pc.setLocalDescription(local);
    await iceDone(pc);
    pending.set(offerId, pc);
    send({offers: [{offer_id: offerId, offer: pc.localDescription.toJSON()}]});
  }
  send({});
  await offer();
  const timer = setInterval(() => send({}), intervalMs);
  return {
    peerId,
    advertisement: ad,
    peers: () => [...peers.values()],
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
