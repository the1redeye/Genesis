// CPU checkpoint peer whose state lives in another provider process.
// This stores checkpoints. It does not execute guest instructions.
export function createRemoteCpuPeer({id, origin, token}) {
  if (!id || !origin || !token) throw Error('Remote CPU peer configuration required');
  let up = true;
  let epoch = 0;
  const headers = {authorization: 'Bearer ' + token};
  return {
    id,
    live() { return up; },
    stop() { up = false; epoch = 0; },
    async commit(nextEpoch, bytes) {
      if (!up) throw Error('CPU provider offline');
      const response = await fetch(origin + '/v1/cpu/checkpoint', {method: 'PUT', headers, body: bytes});
      if (!response.ok) throw Error('CPU checkpoint failed');
      epoch = nextEpoch;
    },
    async latest() {
      if (!up) throw Error('CPU provider offline');
      const response = await fetch(origin + '/v1/cpu/checkpoint', {headers});
      if (!response.ok) throw Error('No CPU checkpoint');
      return {epoch, bytes: new Uint8Array(await response.arrayBuffer())};
    },
    async epoch() { return up ? epoch : 0; }
  };
}
