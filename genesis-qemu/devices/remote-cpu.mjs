// CPU checkpoint peer whose state lives in another provider process.
// This stores checkpoints. It does not execute guest instructions.
export function createRemoteCpuPeer({id, origin, token}) {
  if (!id || !origin || !token) throw Error('Remote CPU peer configuration required');
  let up = true;
  let epoch = 0;
  const headers = {authorization: 'Bearer ' + token};
  async function readCheckpoint() {
    if (!up) throw Error('CPU provider offline');
    const response = await fetch(origin + '/v1/cpu/checkpoint', {headers});
    if (response.status === 404) {
      epoch = 0;
      return null;
    }
    if (!response.ok) throw Error('No CPU checkpoint');
    const stored = Number(response.headers.get('x-genesis-cpu-epoch'));
    if (!Number.isSafeInteger(stored) || stored < 1) throw Error('CPU provider did not report its epoch');
    epoch = stored;
    return {epoch, bytes: new Uint8Array(await response.arrayBuffer())};
  }
  return {
    id,
    live() { return up; },
    stop() { up = false; epoch = 0; },
    async commit(nextEpoch, bytes) {
      if (!up) throw Error('CPU provider offline');
      if (!Number.isSafeInteger(nextEpoch) || nextEpoch < 1) throw Error('Bad CPU epoch');
      const response = await fetch(origin + '/v1/cpu/checkpoint', {
        method: 'PUT',
        headers: {...headers, 'x-genesis-cpu-epoch': String(nextEpoch)},
        body: bytes
      });
      if (!response.ok) throw Error('CPU checkpoint failed');
      epoch = nextEpoch;
    },
    async latest() {
      const stored = await readCheckpoint();
      if (!stored) throw Error('No CPU checkpoint');
      return stored;
    },
    async epoch() {
      if (!up) return 0;
      await readCheckpoint();
      return epoch;
    }
  };
}
