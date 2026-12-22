// RAM shards and storage objects carried on a direct WebRTC data channel.
// The page index stays with the shard. This is guest physical RAM, not swap.
import {WIDTH} from '../../genesis-ram/pages.mjs';

const HOLD = 1;
const TAKE = 2;
const PUT = 3;
const GET = 4;
const PING = 5;

function bytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw Error('Expected a binary shard frame');
}

export function bindRamProvider(channel, store = new Map()) {
  channel.binaryType = 'arraybuffer';
  channel.addEventListener('message', event => {
    if (typeof event.data === 'string') return;
    const frame = bytes(event.data);
    const op = frame[0];
    const reply = opByte => {
      const out = new Uint8Array(2 + (opByte === TAKE ? WIDTH : 0));
      out[0] = op;
      out[1] = 0;
      return out;
    };
    try {
      if (op === PING && frame.length === 1) {
        channel.send(Uint8Array.of(PING, 0));
        return;
      }
      if (op === HOLD && frame.length === 5 + WIDTH) {
        const page = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
        store.set(page, frame.slice(5));
        channel.send(reply(HOLD));
        return;
      }
      if (op === TAKE && frame.length === 5) {
        const page = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
        const shard = store.get(page);
        if (!shard) throw Error('Missing RAM shard');
        const out = reply(TAKE);
        out.set(shard, 2);
        channel.send(out);
        return;
      }
      throw Error('Bad RAM frame');
    } catch {
      channel.send(Uint8Array.of(op || 0, 1));
    }
  });
  return store;
}

export function bindStorageProvider(channel, store = new Map()) {
  channel.binaryType = 'arraybuffer';
  channel.addEventListener('message', event => {
    if (typeof event.data === 'string') return;
    const frame = bytes(event.data);
    const op = frame[0];
    try {
      if (op === PUT && frame.length > 33) {
        const hash = [...frame.subarray(1, 33)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        store.set(hash, frame.slice(33));
        channel.send(Uint8Array.of(PUT, 0));
        return;
      }
      if (op === GET && frame.length === 33) {
        const hash = [...frame.subarray(1, 33)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        const object = store.get(hash);
        if (!object) throw Error('Missing storage object');
        const out = new Uint8Array(2 + object.length);
        out[0] = GET;
        out.set(object, 2);
        channel.send(out);
        return;
      }
      throw Error('Bad storage frame');
    } catch {
      channel.send(Uint8Array.of(op || 0, 1));
    }
  });
  return store;
}

function call(channel, frame, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      channel.removeEventListener('message', onMessage);
      reject(Error('Provider channel timed out'));
    }, timeoutMs);
    function onMessage(event) {
      if (typeof event.data === 'string') return;
      const reply = bytes(event.data);
      if (reply[0] !== frame[0]) return;
      clearTimeout(timer);
      channel.removeEventListener('message', onMessage);
      if (reply[1] !== 0) reject(Error('Provider rejected the request'));
      else resolve(reply);
    }
    channel.addEventListener('message', onMessage);
    channel.send(frame);
  });
}

export function createChannelMemoryPeer({id, channel}) {
  if (!id || !channel) throw Error('Browser RAM peer needs an id and a data channel');
  let up = true;
  channel.binaryType = 'arraybuffer';
  const stop = () => { up = false; };
  channel.addEventListener('close', stop);
  return {
    id,
    live() { return up && channel.readyState === 'open'; },
    stop() { up = false; try { channel.close(); } catch {} },
    async hold(page, shard) {
      if (!this.live()) throw Error('RAM provider offline');
      if (!(shard instanceof Uint8Array) || shard.length !== WIDTH) throw Error('Bad shard');
      const frame = new Uint8Array(5 + WIDTH);
      frame[0] = HOLD;
      new DataView(frame.buffer).setUint32(1, page);
      frame.set(shard, 5);
      await call(channel, frame);
    },
    async take(page) {
      if (!this.live()) throw Error('RAM provider offline');
      const frame = new Uint8Array(5);
      frame[0] = TAKE;
      new DataView(frame.buffer).setUint32(1, page);
      const reply = await call(channel, frame);
      if (reply.length !== 2 + WIDTH) throw Error('Short RAM shard');
      return reply.slice(2);
    },
    has() { return this.live(); },
    pages() { return this.live() ? 1 : 0; }
  };
}

export async function pingChannel(channel) {
  const started = performance.now();
  await call(channel, Uint8Array.of(PING), 4000);
  return Math.max(0, Math.round(performance.now() - started));
}

export function createChannelStoragePeer({id, channel}) {
  if (!id || !channel) throw Error('Browser storage peer needs an id and a data channel');
  let up = true;
  channel.binaryType = 'arraybuffer';
  channel.addEventListener('close', () => { up = false; });
  return {
    id,
    live() { return up && channel.readyState === 'open'; },
    stop() { up = false; try { channel.close(); } catch {} },
    async put(hash, bytes) {
      if (!this.live()) throw Error('Storage provider offline');
      if (!/^[0-9a-f]{64}$/.test(hash) || !(bytes instanceof Uint8Array) || !bytes.length) throw Error('Bad storage object');
      const frame = new Uint8Array(33 + bytes.length);
      frame[0] = PUT;
      frame.set(hash.match(/../g).map(part => parseInt(part, 16)), 1);
      frame.set(bytes, 33);
      await call(channel, frame);
    },
    async get(hash) {
      if (!this.live()) throw Error('Storage provider offline');
      const frame = new Uint8Array(33);
      frame[0] = GET;
      frame.set(hash.match(/../g).map(part => parseInt(part, 16)), 1);
      const reply = await call(channel, frame);
      if (reply.length < 3) throw Error('Short storage object');
      return reply.slice(2);
    }
  };
}
