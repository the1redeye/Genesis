// RAM peer whose shards live in another provider process.
export function createRemoteMemoryPeer({id, origin, token}) {
  if (!id || !origin || !token) throw Error('Remote RAM peer configuration required');
  let up = true;
  const headers = {authorization: 'Bearer ' + token};
  return {
    id,
    origin,
    live() { return up; },
    stop() { up = false; },
    async hold(page, shard) {
      if (!up) throw Error('RAM provider offline');
      const response = await fetch(origin + '/v1/ram/' + page, {method: 'PUT', headers, body: shard});
      if (!response.ok) throw Error('RAM hold failed');
    },
    async take(page) {
      if (!up) throw Error('RAM provider offline');
      const response = await fetch(origin + '/v1/ram/' + page, {headers});
      if (!response.ok) throw Error('Missing RAM shard');
      return new Uint8Array(await response.arrayBuffer());
    },
    has() { return up; },
    pages() { return up ? 1 : 0; }
  };
}
