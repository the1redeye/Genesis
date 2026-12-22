// Browser/Node mailbox for provider-backed guest physical RAM.
import {createPhysicalMemory, createMemoryPeer, PAGE} from './physical.mjs';

const sessions = new Map();
const attached = new WeakSet();
const fabricWorkers = new Set();
const fabricCommandBuffers = [];
export const RAM_COMMAND = 'genesis-ram-io-v147';

export let fabricCommand = null;
export let fabricCtrl = null;
export let fabricCounters = null;
let issuedFabricCommand = null;

function rememberFabricCommand(buffer) {
  if (!fabricCommandBuffers.includes(buffer)) fabricCommandBuffers.push(buffer);
  const view = new Int32Array(buffer);
  // A provider may still be polling the buffer it published. Keep an
  // outstanding command visible there even if the shared-buffer message
  // has not been delivered yet.
  if (fabricCommand && view.buffer !== fabricCommand.buffer) {
    Atomics.store(view, 1, Atomics.load(fabricCommand, 1));
  }
  if (issuedFabricCommand !== null) Atomics.store(view, 0, issuedFabricCommand);
  return view;
}

function fabricCommandViews() {
  const views = fabricCommandBuffers.map(buffer => new Int32Array(buffer));
  if (fabricCommand && !fabricCommandBuffers.includes(fabricCommand.buffer)) views.push(fabricCommand);
  return views;
}

export function storeFabricCommand(index, value) {
  if (index === 0) issuedFabricCommand = value;
  const views = fabricCommandViews();
  if (!views.length) throw Error('Genesis fabric command channel missing');
  for (const view of views) Atomics.store(view, index, value);
}

export function fabricCommandCleared() {
  const views = fabricCommandViews();
  if (!views.length || issuedFabricCommand === null) return !views.length ? false : true;
  // The running provider clears only the buffer it polls. Idle providers do
  // not poll, so one cleared buffer is enough to prove the command was taken.
  if (views.some(view => Atomics.load(view, 0) === 0)) {
    issuedFabricCommand = null;
    return true;
  }
  return false;
}

export const fabricDiag = {workers:0, ready:0, posts:0, diag:0};

export function bindFabricCommand(command) {
  fabricCommand = command;
  fabricDiag.workers = fabricWorkers.size;
  for (const worker of fabricWorkers) {
    try {
      worker.postMessage({cmd:'genesis-fabric-cmd-set', buffer:command.buffer});
      fabricDiag.posts++;
    } catch {}
  }
}

export function bindFabricCtrl(ctrl) {
  fabricCtrl = ctrl;
  for (const worker of fabricWorkers) {
    try {
      worker.postMessage({cmd:'genesis-fabric-ctrl-set', buffer:ctrl.buffer});
      fabricDiag.posts++;
    } catch {}
  }
}

export function readFabricCounters() {
  if (!fabricCounters) return null;
  const n = fabricCounters.length;
  const out = {};
  const names = ['magic','owner','leaseHeld','grants','releases','ramFillOutstanding','ramWritebackOutstanding','ramReq','ramResp','cpuReq','cpuResp','atomicsWait','atomicsNotify','waitThread','lockOwner','lockWaiter','circular','tb','epoch','irq','timer','dirty','resident','execProvider','providerTb0','providerTb1','providerTb2','providerTb3','providerBeat0','providerBeat1','providerBeat2','providerBeat3','execRet','irqMask','exitReq','halted','beforeTb','eip','serialWrites','haltedLive','irqRequest','virtualClock','hostClock','phase','apicInitial','apicExpiry','timerPending','machineReady','cpuThread','liveEip','canRun','runningOwner','wakeups','supervisor','isSelf','poll','hardSeen','eflags','pollSelf','tpr','irrWord','isrWord','ppr','apicOn','timerHandler','exitCheck','cleared','exceptionIndex','lookup','tbMiss','tbHit','tbGen','exceptionCount','lastException','cr2','tbFlush','tbFlushDone'];
  for (let i = 0; i < n && i < names.length; i++) out[names[i]] = Atomics.load(fabricCounters, i);
  return out;
}

export function attachGenesisRamToWorker(worker) {
  if (attached.has(worker)) return worker;
  fabricWorkers.add(worker);
  if (fabricCommand) {
    try { worker.postMessage({cmd:'genesis-fabric-cmd-set', buffer:fabricCommand.buffer}); fabricDiag.posts++; } catch {}
  }
  if (fabricCtrl) {
    try { worker.postMessage({cmd:'genesis-fabric-ctrl-set', buffer:fabricCtrl.buffer}); fabricDiag.posts++; } catch {}
  }
  worker.addEventListener('message', event => {
    const m = event.data;
    if (m?.cmd === 'genesis-fabric-cmd-v147' && m.buffer instanceof SharedArrayBuffer) {
      event.stopImmediatePropagation();
      fabricDiag.ready++;
      // Each provider may publish its own buffer. Keep the first one as the
      // shared buffer, and remember every published buffer so a provider that
      // missed the shared-buffer message still sees the command it polls.
      rememberFabricCommand(m.buffer);
      if (!fabricCommand) fabricCommand = new Int32Array(m.buffer);
      bindFabricCommand(fabricCommand);
      return;
    }
    if (m?.cmd === 'genesis-fabric-ctrl-v147' && m.buffer instanceof SharedArrayBuffer) {
      event.stopImmediatePropagation();
      if (!fabricCtrl) bindFabricCtrl(new Int32Array(m.buffer));
      else bindFabricCtrl(fabricCtrl);
      return;
    }
    if (m?.cmd === 'genesis-fabric-diag-v147' && m.buffer instanceof SharedArrayBuffer) {
      event.stopImmediatePropagation();
      fabricCounters = new Int32Array(m.buffer);
      fabricDiag.diag++;
      return;
    }
    if (m?.cmd !== RAM_COMMAND) return;
    event.stopImmediatePropagation();
    if (typeof m.token === 'string' && /^[0-9a-f]{32}$/.test(m.token)) void sessions.get(m.token)?.(m);
  }, {capture: true});
  attached.add(worker);
  return worker;
}

export function installGenesisRamWorkerBridge() {
  const Original = globalThis.Worker;
  if (typeof Original !== 'function') throw Error('Worker unavailable');
  class RamWorker extends Original {
    constructor(...args) { super(...args); attachGenesisRamToWorker(this); }
  }
  globalThis.Worker = RamWorker;
  return () => { if (globalThis.Worker === RamWorker) globalThis.Worker = Original; };
}

export function startPhysicalRamFabric(pageCount = 65536) {
  const peers = Array.from({length: 7}, (_, i) => createMemoryPeer('ram-peer-' + i));
  const memory = createPhysicalMemory(peers.slice(0, 5), pageCount);
  return {peers, memory};
}

export function createGenesisRamMailbox(memory, report = {}) {
  const browser = typeof window !== 'undefined';
  if (browser && !globalThis.crossOriginIsolated) throw Error('RAM mailbox requires COOP/COEP');
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
  const channel = browser ? null : new BroadcastChannel('genesis-ram-v147:' + token);
  let closed = false;
  const finish = (flag, status) => {
    if (Atomics.compareExchange(flag, 0, 0, status) === 0) Atomics.notify(flag, 0);
  };
  const serve = async m => {
    if (!m || !(m.buffer instanceof SharedArrayBuffer) || m.buffer.byteLength < 4) return;
    const flag = new Int32Array(m.buffer, 0, 1);
    if (Atomics.load(flag, 0) !== 0) return;
    try {
      if (closed) throw Error('RAM mailbox closed');
      const count = m.count;
      if (!Number.isInteger(m.page) || m.page < 0 || !Number.isInteger(count) || count < 1 || count > 16)
        throw Error('Bad RAM request');
      report.ramMailboxReq = (report.ramMailboxReq || 0) + 1;
    report.ramOutstanding = (report.ramOutstanding || 0) + 1;
    if (m.op === 'fill') {
        if (m.buffer.byteLength !== 4 + count * PAGE) throw Error('Bad fill buffer');
        const bytes = count === 1 ? await memory.fill(m.page) : await memory.fillRange(m.page, count);
        if (bytes.length !== count * PAGE) throw Error('Short RAM fill');
        new Uint8Array(m.buffer, 4).set(bytes);
        report.ramProviderFills = memory.stats.providerFills;
        report.ramZeroFills = memory.stats.zeroFills;
        report.ramFills = memory.stats.fills;
        report.ramMailboxResp = (report.ramMailboxResp || 0) + 1;
        report.ramOutstanding = Math.max(0, (report.ramOutstanding || 1) - 1);
        report.ramNotify = (report.ramNotify || 0) + 1;
        finish(flag, 1);
        return;
      }
      if (m.op === 'commit') {
        if (m.buffer.byteLength !== 4 + count * PAGE) throw Error('Bad commit buffer');
        const bytes = new Uint8Array(m.buffer, 4, count * PAGE);
        if (count === 1) await memory.commit(m.page, bytes);
        else await memory.commitRange(m.page, bytes);
        report.ramCommits = memory.stats.commits;
        report.ramCommittedPages = memory.committed();
        report.ramMailboxResp = (report.ramMailboxResp || 0) + 1;
        report.ramOutstanding = Math.max(0, (report.ramOutstanding || 1) - 1);
        report.ramNotify = (report.ramNotify || 0) + 1;
        finish(flag, 1);
        return;
      }
      throw Error('Unknown RAM op');
    } catch (error) {
      report.ramMailboxFailures = (report.ramMailboxFailures || 0) + 1;
      report.lastRamError = String(error?.message || error);
      report.ramOutstanding = Math.max(0, (report.ramOutstanding || 1) - 1);
      finish(flag, -1);
    }
  };
  if (browser) sessions.set(token, serve);
  else channel.onmessage = ({data}) => { void serve(data); };
  return Object.freeze({
    token,
    memory,
    close() {
      if (closed) return;
      closed = true;
      sessions.delete(token);
      channel?.close();
    }
  });
}
