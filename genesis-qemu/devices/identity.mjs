// Machine identity used to decide whether a provider is another device.
// A client cannot declare itself physical. Loopback and this host's own
// addresses are never physical peers.
import {readFileSync} from 'node:fs';
import os from 'node:os';

export function machineIdentity() {
  const machineId = (process.env.GENESIS_MACHINE_ID || readFileSync('/etc/machine-id', 'utf8')).trim();
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  if (!/^[a-f0-9-]{8,64}$/i.test(machineId)) throw Error('Machine identity unavailable');
  return {machineId, bootId, hostname: os.hostname()};
}

export function localAddresses() {
  const addresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      addresses.add(entry.address);
      if (entry.family === 'IPv4') addresses.add('::ffff:' + entry.address);
    }
  }
  return addresses;
}

export function normalizeAddress(address) {
  if (!address) return '';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

export function isPhysicalPeer({remoteAddress, machineId}, local = machineIdentity(), addresses = localAddresses()) {
  const remote = normalizeAddress(remoteAddress);
  if (!remote || addresses.has(remoteAddress) || addresses.has(remote)) return false;
  if (!machineId || machineId === local.machineId) return false;
  return true;
}
