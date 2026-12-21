// Genesis CPU provider fabric. Independent workers hold replicated
// architectural checkpoints. Execution leases are granted per slice.
const must = (ok, msg) => { if (!ok) throw Error(msg); };

export function createCpuPeer(id) {
  must(typeof id === 'string' && id, 'CPU peer id required');
  let up = true;
  let checkpoint = null;
  return {
    id,
    live() { return up; },
    stop() { up = false; checkpoint = null; },
    commit(epoch, bytes) {
      must(up, 'CPU provider offline');
      must(Number.isSafeInteger(epoch) && epoch >= 1, 'Bad CPU epoch');
      must(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 65536, 'Bad CPU checkpoint');
      checkpoint = {epoch, bytes: bytes.slice()};
    },
    latest() {
      must(up, 'CPU provider offline');
      must(checkpoint, 'No CPU checkpoint');
      return {epoch: checkpoint.epoch, bytes: checkpoint.bytes.slice()};
    },
    epoch() { return up && checkpoint ? checkpoint.epoch : 0; }
  };
}

export function createCpuFabric(initial) {
  must(initial.length === 3 && new Set(initial.map(p => p.id)).size === 3, 'Need three CPU providers');
  let peers = [...initial];
  let owner = peers[0].id;
  let epoch = 0;
  let slices = 0;
  let grants = 0;
  const lost = [];
  function live() { return peers.filter(p => p.live()); }
  function quorum() {
    const alive = live();
    must(alive.length >= 2, 'CPU quorum lost');
    return alive;
  }
  return {
    owner: () => owner,
    epoch: () => epoch,
    slices: () => slices,
    grants: () => grants,
    lost: () => [...lost],
    replicas: () => live().length,
    grant() {
      const alive = quorum();
      must(alive.some(p => p.id === owner), 'CPU owner offline');
      grants++;
      return {owner, epoch, slice: grants};
    },
    async commit(bytes) {
      const alive = quorum();
      epoch++;
      slices++;
      for (const peer of alive) await peer.commit(epoch, bytes);
      const epochs = await Promise.all(alive.map(peer => peer.epoch()));
      must(epochs.every(value => value === epoch), 'CPU checkpoint was not replicated');
      return epoch;
    },
    async restore() {
      const alive = quorum();
      const epochs = await Promise.all(alive.map(async peer => ({peer, epoch: await peer.epoch()})));
      const latest = Math.max(...epochs.map(item => item.epoch));
      must(latest >= 1, 'No committed CPU state');
      const copies = await Promise.all(epochs.filter(item => item.epoch === latest).map(item => item.peer.latest()));
      must(copies.length >= 2, 'CPU restore needs two matching replicas');
      const first = copies[0].bytes;
      must(copies.every(c => c.bytes.length === first.length && c.bytes.every((b, i) => b === first[i])),
        'CPU replicas diverged');
      return {epoch: latest, bytes: first, replicas: copies.length};
    },
    lose(id) {
      const peer = peers.find(p => p.id === id);
      must(peer && peer.live(), 'CPU provider already offline');
      peer.stop();
      lost.push(id);
      const alive = quorum();
      if (owner === id) owner = alive[0].id;
      return {lost: id, owner, replicas: alive.length};
    },
    async adopt(next, spareId) {
      must(next && typeof next.id === 'string' && !peers.some(peer => peer.id === next.id && peer.live()),
        'Additional CPU provider required');
      const spare = peers.find(peer => peer.id === spareId && peer.live());
      must(spare && spare.id !== owner, 'CPU spare required');
      const snapshot = epoch ? await this.restore() : null;
      if (snapshot) await next.commit(snapshot.epoch, snapshot.bytes);
      spare.stop();
      peers = peers.filter(peer => peer.live()).concat(next);
      must(peers.length === 3, 'CPU fabric needs three live providers');
      return {replicas: 3, epoch, provider: next.id, owner};
    },
    async replace(next) {
      must(next && typeof next.id === 'string' && !peers.some(p => p.id === next.id && p.live()),
        'Replacement CPU provider required');
      const snapshot = epoch ? await this.restore() : null;
      peers = peers.filter(p => p.live()).concat(next);
      must(peers.length === 3, 'CPU fabric needs three live providers');
      if (snapshot) await next.commit(snapshot.epoch, snapshot.bytes);
      return {replicas: 3, epoch};
    }
  };
}
