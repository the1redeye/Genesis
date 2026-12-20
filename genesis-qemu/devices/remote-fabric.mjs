// Guest RAM backed by provider processes listed by the enrollment directory.
// Same-host processes are not physical distribution. CPU execution stays on
// the machine running QEMU until a remote device runs a QEMU provider.
import {createPhysicalMemory} from '../../genesis-ram/physical.mjs';
import {createRemoteMemoryPeer} from './remote-ram.mjs';

export function startRemoteRamFabric(providers, token, pageCount = 65536) {
  const ram = (providers || []).filter(provider => provider.role === 'ram' && provider.online !== false && provider.origin);
  if (ram.length < 7) throw Error('Remote RAM needs seven enrolled providers');
  if (typeof token !== 'string' || token.length < 32) throw Error('Provider token required');
  const peers = ram.slice(0, 7).map(provider => createRemoteMemoryPeer({
    id: provider.id,
    origin: provider.origin,
    token
  }));
  const memory = createPhysicalMemory(peers.slice(0, 5), pageCount);
  return {peers, memory};
}
