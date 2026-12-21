// Local collective. The machine running Genesis is the first provider.
// Remote peers are enrolled only after they answer the local collective key.
// Discovery never owns startup, and losing peers returns to local operation
// when the local device can still host the guest.
import {WIDTH} from '../../genesis-ram/pages.mjs';

export function createCollective({machineId = 'local', key, hardware}) {
  if (typeof key !== 'string' || key.length < 16) throw Error('Collective key required');
  const peers = new Map();
  const state = {
    mode: 'standalone',
    local: {
      machineId,
      cpu: true,
      ram: true,
      storage: true,
      gpu: hardware?.gpu?.available === true,
      network: hardware?.network?.available === true,
      hardware
    },
    enrolled: [],
    rejected: [],
    hotAdds: [],
    recoveries: []
  };

  function snapshot() {
    state.enrolled = [...peers.values()].map(peer => ({
      machineId: peer.machineId,
      cpu: peer.cpu,
      ram: peer.ram,
      storage: peer.storage,
      physical: false
    }));
    state.mode = peers.size ? 'collective' : 'standalone';
    return structuredClone(state);
  }

  async function enroll(swarm, link, presentedKey) {
    const advertisement = link.advertisement;
    if (!advertisement?.machineId) throw Error('Peer advertisement missing');
    if (presentedKey !== key) {
      state.rejected.push(advertisement.machineId);
      snapshot();
      throw Error('Peer authentication failed');
    }
    const channel = link.channel;
    if (!channel) throw Error('Peer channel missing');
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Peer enrollment timed out')), 8000);
      const onMessage = event => {
        if (typeof event.data !== 'string') return;
        let body;
        try { body = JSON.parse(event.data); } catch { return; }
        if (body?.genesisEnrolled === undefined) return;
        clearTimeout(timer);
        channel.removeEventListener('message', onMessage);
        resolve(body);
      };
      channel.addEventListener('message', onMessage);
      channel.send(JSON.stringify({genesisEnroll: presentedKey}));
    });
    if (reply.genesisEnrolled !== true) {
      state.rejected.push(advertisement.machineId);
      snapshot();
      throw Error('Peer authentication failed');
    }
    peers.set(advertisement.machineId, {
      machineId: advertisement.machineId,
      peerId: link.peerId,
      cpu: advertisement.cpu === true,
      ram: advertisement.ram === true,
      storage: advertisement.storage === true,
      channel
    });
    return snapshot();
  }

  async function hotAdd(swarm, machine, payload) {
    const peer = peers.get(machine);
    if (!peer) throw Error('Peer is not enrolled');
    const added = {machineId: machine, ram: false, storage: false, cpu: false};
    if (peer.ram) {
      const channel = await swarm.openRam(peer.peerId);
      const {createChannelMemoryPeer} = await import('./shard-link.mjs');
      const memory = createChannelMemoryPeer({id: machine, channel});
      const page = payload.ramPage;
      const shard = page instanceof Uint8Array ? page : Uint8Array.from(page);
      await memory.hold(1, shard);
      const back = await memory.take(1);
      if (back.length !== shard.length || back.some((byte, index) => byte !== shard[index])) {
        throw Error('Hot-added RAM provider did not return the guest page');
      }
      peer.memory = memory;
      added.ram = true;
    }
    if (peer.storage || peer.cpu) {
      const channel = await swarm.openStorage(peer.peerId);
      const {createChannelStoragePeer} = await import('./shard-link.mjs');
      const storage = createChannelStoragePeer({id: machine, channel});
      if (peer.storage) {
        const storedBytes = payload.storageBytes instanceof Uint8Array ? payload.storageBytes : Uint8Array.from(payload.storageBytes);
        await storage.put(payload.storageHash, storedBytes);
        const stored = await storage.get(payload.storageHash);
        if (stored.length !== storedBytes.length || stored.some((byte, index) => byte !== storedBytes[index])) {
          throw Error('Hot-added storage provider did not return the object');
        }
        added.storage = true;
      }
      if (peer.cpu) {
        const cpuBytes = payload.cpuBytes instanceof Uint8Array ? payload.cpuBytes : Uint8Array.from(payload.cpuBytes);
        await storage.put(payload.cpuHash, cpuBytes);
        const checkpoint = await storage.get(payload.cpuHash);
        if (checkpoint.length !== cpuBytes.length || checkpoint.some((byte, index) => byte !== cpuBytes[index])) {
          throw Error('Hot-added CPU provider did not return the checkpoint');
        }
        added.cpu = true;
        added.cpuExecution = 'local-qemu';
      }
      peer.storagePeer = storage;
    }
    state.hotAdds.push(added);
    snapshot();
    return added;
  }

  async function readRam(machine) {
    const peer = peers.get(machine);
    if (!peer?.memory) throw Error('RAM provider is not enrolled');
    return peer.memory.take(1);
  }

  function drop(machine) {
    const peer = peers.get(machine);
    if (!peer) throw Error('Peer is not enrolled');
    peers.delete(machine);
    state.recoveries.push({lost: machine, survivors: [...peers.keys()], mode: peers.size ? 'collective' : 'standalone'});
    return snapshot();
  }

  return {
    key,
    snapshot,
    enroll,
    hotAdd,
    readRam,
    drop,
    shardBytes: WIDTH
  };
}
