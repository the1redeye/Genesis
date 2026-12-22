// Locality-aware placement. Any peer can compute the same result from
// advertisements. There is no permanent master.
function score(peer) {
  return (peer.stability * 1000) - peer.latencyMs;
}

function byRegion(peers, role, count) {
  const eligible = peers.filter(peer => peer[role]).sort((a, b) => score(b) - score(a));
  const chosen = [];
  const regions = new Set();
  for (const peer of eligible) {
    if (chosen.length >= count) break;
    if (regions.has(peer.region) && eligible.some(other => !regions.has(other.region) && !chosen.includes(other))) continue;
    chosen.push(peer);
    regions.add(peer.region);
  }
  for (const peer of eligible) {
    if (chosen.length >= count) break;
    if (!chosen.includes(peer)) chosen.push(peer);
  }
  if (chosen.length < count) throw Error('Not enough ' + role + ' replicas');
  return chosen;
}

export function placeHardware(peers, hot = {}) {
  if (!Array.isArray(peers) || peers.length < 1) throw Error('Placement needs advertisements');
  const hotIds = new Set([...(hot.ram || []), ...(hot.storage || [])]);
  const hotPeers = peers.filter(peer => hotIds.has(peer.machineId));
  const anchor = hotPeers.length ? hotPeers : peers;
  const cpus = peers.filter(peer => peer.cpu);
  if (!cpus.length) throw Error('No CPU provider advertised');
  const cpu = cpus.slice().sort((a, b) => {
    const near = peer => anchor.reduce((sum, item) => sum + Math.abs(peer.latencyMs - item.latencyMs) + (peer.region === item.region ? 0 : 25), 0);
    return near(a) - near(b) || score(b) - score(a);
  })[0];
  const ramReplicas = byRegion(peers, 'ram', Math.min(3, peers.filter(peer => peer.ram).length));
  const storageReplicas = byRegion(peers, 'storage', Math.min(3, peers.filter(peer => peer.storage).length));
  return {
    cpu: cpu.machineId,
    ramReplicas: ramReplicas.map(peer => peer.machineId),
    storageReplicas: storageReplicas.map(peer => peer.machineId),
    ramRegions: [...new Set(ramReplicas.map(peer => peer.region))],
    storageRegions: [...new Set(storageReplicas.map(peer => peer.region))],
    master: null
  };
}
