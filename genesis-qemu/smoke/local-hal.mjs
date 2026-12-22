// Local device inventory for the Genesis hardware abstraction layer.
// This reads the machine that is running Genesis. It does not contact a peer,
// tracker, or enrollment service.
import fs from 'node:fs';
import os from 'node:os';

function diskBytes(target) {
  const stat = fs.statfsSync(target);
  return {
    bytes: Number(stat.blocks) * Number(stat.bsize),
    freeBytes: Number(stat.bavail) * Number(stat.bsize)
  };
}

function gpuInventory() {
  try {
    const adapters = fs.readdirSync('/dev/dri').filter(name => name.startsWith('card') || name.startsWith('render'));
    return {available: adapters.length > 0, adapters, guestDisplay: 'qemu-stdvga'};
  } catch {
    return {available: false, adapters: [], guestDisplay: 'qemu-stdvga'};
  }
}

export function localHardware({storagePath = '/'} = {}) {
  const cpus = os.cpus();
  const storage = diskBytes(storagePath);
  const interfaces = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      interfaces.push({
        name,
        address: entry.address,
        family: entry.family,
        internal: entry.internal === true
      });
    }
  }
  const external = interfaces.filter(entry => !entry.internal);
  return {
    source: 'local-device',
    provider: 'local',
    cpu: {
      vcpus: cpus.length,
      model: cpus[0]?.model || 'unknown'
    },
    ram: {
      bytes: os.totalmem(),
      freeBytes: os.freemem()
    },
    storage,
    gpu: gpuInventory(),
    network: {
      interfaces,
      externalInterfaces: external.length,
      // Capability is present even when no peer or route is in use.
      available: interfaces.length > 0
    }
  };
}

export function canHostGuest(hardware, {vcpus = 1, memoryMiB = 256} = {}) {
  return hardware?.cpu?.vcpus >= vcpus && hardware?.ram?.bytes >= memoryMiB * 1024 * 1024 && hardware?.storage?.freeBytes > 0;
}
