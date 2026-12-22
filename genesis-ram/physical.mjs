// Provider-backed guest physical RAM. This is not the swap pager.
// Guest pages are 4 KiB, versioned, and stored as 3+2 shards on independent
// simulated workers. A local QEMU RAMBlock is only a cache.
import {encode, decode, PAGE, WIDTH} from './pages.mjs';
import {sha256} from '../genesis-storage/disk.mjs';

const must = (ok, msg) => { if (!ok) throw Error(msg); };
export {PAGE, WIDTH};

export function createMemoryPeer(id) {
  must(typeof id === 'string' && id, 'RAM peer id required');
  const shards = new Map();
  let up = true;
  return {
    id,
    live() { return up; },
    stop() { up = false; shards.clear(); },
    hold(page, shard) {
      must(up, 'RAM provider offline');
      must(Number.isInteger(page) && page >= 0, 'Bad page');
      must(shard instanceof Uint8Array && shard.length === WIDTH, 'Bad shard');
      shards.set(page, shard.slice());
    },
    take(page) {
      must(up, 'RAM provider offline');
      const data = shards.get(page);
      must(data, 'Missing RAM shard');
      return data.slice();
    },
    has(page) { return up && shards.has(page); },
    pages() { return up ? shards.size : 0; }
  };
}

function placement(peers) {
  must(peers.length === 5 && new Set(peers.map(p => p.id)).size === 5, 'Need five distinct RAM peers');
  return [...peers];
}

export function createPhysicalMemory(initial, pageCount) {
  must(Number.isSafeInteger(pageCount) && pageCount > 0 && pageCount <= 65536, 'Invalid guest page count');
  let peers = placement(initial);
  let tail = Promise.resolve();
  const table = new Map();
  const stats = {
    fills: 0, commits: 0, providerFills: 0, zeroFills: 0,
    reconstructions: 0, repairs: 0, lost: [], replicas: 5
  };
  function serial(action) {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  function bounds(n) { must(Number.isInteger(n) && n >= 0 && n < pageCount, 'Page out of bounds'); }
  async function collect(n) {
    const entry = table.get(n);
    if (!entry) return null;
    const results = await Promise.allSettled(peers.map(async (p, index) => {
      must(p.live(), 'RAM provider offline');
      return {index, data: await p.take(n)};
    }));
    const valid = results.filter(x => x.status === 'fulfilled').map(x => x.value);
    must(valid.length >= 3, 'Insufficient verified memory shards');
    if (valid.length < 5) stats.reconstructions++;
    const page = decode(valid.slice(0, 3));
    must(await sha256(page) === entry.digest, 'Reconstructed page digest mismatch');
    return {page, entry};
  }
  async function publish(n, bytes) {
    const shards = encode(bytes);
    const digest = await sha256(bytes);
    for (let i = 0; i < 5; i++) {
      must(peers[i].live(), 'RAM provider offline');
      await peers[i].hold(n, shards[i]);
      must((await peers[i].take(n)).every((b, j) => b === shards[i][j]), 'RAM shard readback mismatch');
    }
    const version = (table.get(n)?.version || 0) + 1;
    table.set(n, {version, digest});
    return version;
  }
  return {
    stats,
    pageCount,
    peers: () => peers.map(p => p.id),
    liveCount() { return peers.filter(p => p.live()).length; },
    fill(n) {
      bounds(n);
      return serial(async () => {
        stats.fills++;
        const got = await collect(n);
        if (!got) {
          stats.zeroFills++;
          return new Uint8Array(PAGE);
        }
        stats.providerFills++;
        return got.page;
      });
    },
    fillRange(first, count) {
      must(Number.isInteger(count) && count >= 1 && count <= 16, 'Invalid fill batch');
      return serial(async () => {
        const out = new Uint8Array(count * PAGE);
        for (let i = 0; i < count; i++) {
          bounds(first + i);
          stats.fills++;
          const got = await collect(first + i);
          if (!got) { stats.zeroFills++; }
          else { stats.providerFills++; out.set(got.page, i * PAGE); }
        }
        return out;
      });
    },
    commit(n, bytes) {
      bounds(n);
      must(bytes instanceof Uint8Array && bytes.length === PAGE, 'Wrong page size');
      const copy = bytes.slice();
      return serial(async () => {
        stats.commits++;
        return publish(n, copy);
      });
    },
    commitRange(first, bytes) {
      const count = bytes.length / PAGE;
      must(Number.isInteger(count) && count >= 1 && count <= 16, 'Invalid commit batch');
      const copy = bytes.slice();
      return serial(async () => {
        for (let i = 0; i < count; i++) {
          bounds(first + i);
          stats.commits++;
          await publish(first + i, copy.subarray(i * PAGE, (i + 1) * PAGE));
        }
        return count;
      });
    },
    lose(indices) {
      return serial(async () => {
        must(Array.isArray(indices) && indices.length >= 1 && indices.length <= 2, 'Lose one or two providers');
        const lost = [];
        for (const i of indices) {
          must(peers[i] && peers[i].live(), 'Provider already offline');
          peers[i].stop();
          lost.push(peers[i].id);
        }
        stats.lost.push(...lost);
        stats.replicas = peers.filter(p => p.live()).length;
        must(stats.replicas >= 3, 'RAM redundancy exhausted');
        return lost;
      });
    },
    repair(replacements) {
      return serial(async () => {
        must(replacements.length === 5, 'Repair needs five providers');
        const next = placement(replacements);
        for (const n of table.keys()) {
          const got = await collect(n);
          must(got, 'Committed page disappeared');
          const shards = encode(got.page);
          for (let i = 0; i < 5; i++) await next[i].hold(n, shards[i]);
        }
        peers = next;
        stats.repairs++;
        stats.replicas = 5;
        return table.size;
      });
    },
    replaceOne(index, next) {
      return serial(async () => {
        must(Number.isInteger(index) && index >= 0 && index < peers.length, 'RAM provider index required');
        must(next && typeof next.id === 'string' && !peers.some(peer => peer.id === next.id && peer.live()), 'Replacement RAM provider required');
        for (const n of table.keys()) {
          const got = await collect(n);
          must(got, 'Committed page disappeared');
          const shards = encode(got.page);
          await next.hold(n, shards[index]);
          const back = await next.take(n);
          must(back.length === WIDTH && back.every((byte, offset) => byte === shards[index][offset]), 'Replacement RAM shard mismatch');
        }
        peers[index]?.stop?.();
        peers[index] = next;
        stats.repairs++;
        stats.replicas = peers.filter(peer => peer.live()).length;
        return {replaced: index, pages: table.size, provider: next.id};
      });
    },
    committed() { return table.size; }
  };
}
