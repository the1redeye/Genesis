import {createCpuFabric, createCpuPeer} from './fabric.mjs';

const sessions = new Map();
const attached = new WeakSet();
export const CPU_COMMAND = 'genesis-cpu-io-v147';

export function attachGenesisCpuToWorker(worker) {
  if (attached.has(worker)) return worker;
  worker.addEventListener('message', event => {
    const m = event.data;
    if (m?.cmd !== CPU_COMMAND) return;
    event.stopImmediatePropagation();
    if (typeof m.token === 'string' && /^[0-9a-f]{32}$/.test(m.token)) void sessions.get(m.token)?.(m);
  }, {capture: true});
  attached.add(worker);
  return worker;
}

export function installGenesisCpuWorkerBridge() {
  const Original = globalThis.Worker;
  if (typeof Original !== 'function') throw Error('Worker unavailable');
  class CpuWorker extends Original {
    constructor(...args) { super(...args); attachGenesisCpuToWorker(this); }
  }
  globalThis.Worker = CpuWorker;
  return () => { if (globalThis.Worker === CpuWorker) globalThis.Worker = Original; };
}

export function startCpuFabric() {
  const peers = Array.from({length: 4}, (_, i) => createCpuPeer('cpu-peer-' + i));
  const fabric = createCpuFabric(peers.slice(0, 3));
  return {peers, fabric};
}

export function createGenesisCpuMailbox(fabric, report = {}) {
  const browser = typeof window !== 'undefined';
  if (browser && !globalThis.crossOriginIsolated) throw Error('CPU mailbox requires COOP/COEP');
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  const channel = browser ? null : new BroadcastChannel('genesis-cpu-v147:' + token);
  let closed = false;
  const finish = (flag, status) => {
    if (Atomics.compareExchange(flag, 0, 0, status) === 0) Atomics.notify(flag, 0);
  };
  const serve = async m => {
    if (!m || !(m.buffer instanceof SharedArrayBuffer) || m.buffer.byteLength < 4) return;
    const flag = new Int32Array(m.buffer, 0, 1);
    if (Atomics.load(flag, 0) !== 0) return;
    try {
      if (closed) throw Error('CPU mailbox closed');
      report.cpuMailboxReq = (report.cpuMailboxReq || 0) + 1;
      report.cpuLeaseOwner = fabric.owner();
      if (m.op === 'grant') {
        const grant = fabric.grant();
        const view = new DataView(m.buffer);
        const ownerIndex = Number(String(grant.owner).split('-').pop());
        view.setUint32(4, grant.slice, true);
        view.setUint32(8, ownerIndex, true);
        view.setUint32(12, fabric.grants(), true);
        report.cpuOwner = grant.owner;
        report.cpuOwnerIndex = ownerIndex;
        report.cpuGrants = fabric.grants();
        report.cpuLeaseHeld = true;
        report.cpuMailboxResp = (report.cpuMailboxResp || 0) + 1;
        report.cpuNotify = (report.cpuNotify || 0) + 1;
        finish(flag, 1);
        return;
      }
      if (m.op === 'commit') {
        const bytes = new Uint8Array(m.buffer, 4);
        if (bytes.length < 32) throw Error('Short CPU checkpoint');
        report.cpuEpoch = await fabric.commit(bytes.slice());
        report.cpuSlices = fabric.slices();
        report.cpuLeaseHeld = false;
        report.cpuMailboxResp = (report.cpuMailboxResp || 0) + 1;
        report.cpuNotify = (report.cpuNotify || 0) + 1;
        finish(flag, 1);
        return;
      }
      if (m.op === 'restore') {
        const restored = await fabric.restore();
        if (m.buffer.byteLength !== 4 + restored.bytes.length) throw Error('Bad CPU restore buffer');
        new Uint8Array(m.buffer, 4).set(restored.bytes);
        report.cpuRestores = (report.cpuRestores || 0) + 1;
        report.cpuMailboxResp = (report.cpuMailboxResp || 0) + 1;
        report.cpuNotify = (report.cpuNotify || 0) + 1;
        finish(flag, 1);
        return;
      }
      throw Error('Unknown CPU op');
    } catch (error) {
      report.cpuMailboxFailures = (report.cpuMailboxFailures || 0) + 1;
      report.lastCpuError = String(error?.message || error);
      finish(flag, -1);
    }
  };
  if (browser) sessions.set(token, serve);
  else channel.onmessage = ({data}) => { void serve(data); };
  return Object.freeze({
    token,
    fabric,
    close() {
      if (closed) return;
      closed = true;
      sessions.delete(token);
      channel?.close();
    }
  });
}
