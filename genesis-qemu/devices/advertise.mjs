// Peer capability advertisement. A same-host record is never physical proof.
const roles = new Set(['cpu', 'ram', 'storage']);

export function createAdvertisement({machineId, region, roles: offered, latencyMs, stability, physical = false} = {}) {
  if (typeof machineId !== 'string' || !machineId) throw Error('Machine id required');
  if (typeof region !== 'string' || !region || region.length > 40) throw Error('Region required');
  if (!offered || typeof offered !== 'object') throw Error('Capability roles required');
  const capabilities = {};
  for (const role of roles) capabilities[role] = offered[role] === true;
  if (![...roles].some(role => capabilities[role])) throw Error('Peer must advertise CPU, RAM or storage');
  if (!Number.isFinite(latencyMs) || latencyMs < 0) throw Error('Latency required');
  if (!Number.isFinite(stability) || stability < 0 || stability > 1) throw Error('Stability must be between 0 and 1');
  return {
    genesis: 1,
    machineId,
    region,
    cpu: capabilities.cpu,
    ram: capabilities.ram,
    storage: capabilities.storage,
    latencyMs,
    stability,
    physical: physical === true
  };
}

export function readAdvertisement(value) {
  if (!value || value.genesis !== 1) throw Error('Not a Genesis advertisement');
  return createAdvertisement({
    machineId: value.machineId,
    region: value.region,
    roles: {cpu: value.cpu === true, ram: value.ram === true, storage: value.storage === true},
    latencyMs: value.latencyMs,
    stability: value.stability,
    physical: value.physical === true
  });
}
