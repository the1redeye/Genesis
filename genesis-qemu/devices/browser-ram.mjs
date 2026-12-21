// Guest RAM held by browser providers discovered on the hardware swarm.
// Same-host browsers are not physical devices. There is no permanent master.
import {createPhysicalMemory} from '../../genesis-ram/physical.mjs';
import {createChannelMemoryPeer} from './shard-link.mjs';
import {placeHardware} from './placement.mjs';

export async function connectBrowserRam(swarm, {pageCount = 64, need = 5, timeoutMs = 20000} = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const known = new Set(swarm.seen().map(peer => peer.peerId));
    const ready = swarm.links().filter(link => link.advertisement.ram && known.has(link.peerId));
    if (ready.length >= need) break;
    for (const peer of swarm.seen()) {
      if (!swarm.links().some(link => link.peerId === peer.peerId)) {
        try { await swarm.openPeer(peer.peerId); } catch {}
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const known = new Set(swarm.seen().map(peer => peer.peerId));
  const links = swarm.links().filter(link => link.advertisement.ram && known.has(link.peerId));
  if (links.length < need) throw Error('Need ' + need + ' browser RAM providers');
  const placement = placeHardware([swarm.advertisement, ...links.map(link => link.advertisement)], {
    ram: links.slice(0, 1).map(link => link.advertisement.machineId),
    storage: links.filter(link => link.advertisement.storage).slice(0, 1).map(link => link.advertisement.machineId)
  });
  const chosen = [];
  for (const link of links) {
    const channel = await swarm.openRam(link.peerId);
    chosen.push(createChannelMemoryPeer({id: link.advertisement.machineId, channel}));
    if (chosen.length === need) break;
  }
  if (chosen.length < 5) throw Error('RAM fabric needs five providers');
  const memory = createPhysicalMemory(chosen.slice(0, 5), pageCount);
  // Only distinct physical advertisements count. Same-host browsers stay false.
  const physicalPeers = links
    .filter(link => chosen.some(peer => peer.id === link.advertisement.machineId))
    .filter(link => link.advertisement.physical === true);
  return {
    memory,
    peers: chosen,
    placement,
    physicalNetworkPeers: physicalPeers.length >= 2,
    physicalPeers: physicalPeers.map(link => link.advertisement.machineId)
  };
}
