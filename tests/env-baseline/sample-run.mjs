#!/usr/bin/env node
// Run one command while sampling CPU, memory, and event-loop delay.
import {spawn} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';

const [label, out, command, ...args] = process.argv.slice(2);
if (!label || !out || !command) {
  console.error('usage: sample-run.mjs LABEL OUT.json COMMAND...');
  process.exit(2);
}

function cpu() {
  const parts = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = parts[3] + (parts[4] || 0);
  return {total: parts.reduce((a, b) => a + b, 0), idle};
}
function mem() {
  const text = readFileSync('/proc/meminfo', 'utf8');
  const grab = key => Number((text.match(new RegExp('^' + key + ':\\s+(\\d+)', 'm')) || [])[1] || 0);
  let current = null;
  try { current = Number(readFileSync(cgroupFile('memory.current'), 'utf8')); } catch {}
  return {availableKiB: grab('MemAvailable'), cgroupBytes: current};
}
function cgroupFile(name) {
  const rel = readFileSync('/proc/self/cgroup', 'utf8').split('\n').find(line => line.startsWith('0::'))?.split(':')[2] || '/';
  let dir = '/sys/fs/cgroup' + rel;
  while (dir.startsWith('/sys/fs/cgroup')) {
    const file = dir.replace(/\/$/, '') + '/' + name;
    try { readFileSync(file); return file; } catch {}
    if (dir === '/sys/fs/cgroup' || dir === '/sys/fs/cgroup/') break;
    dir = dir.replace(/\/[^/]+\/?$/, '') || '/sys/fs/cgroup';
  }
  return '/sys/fs/cgroup/' + name;
}
function throttle() {
  try { return readFileSync(cgroupFile('cpu.stat'), 'utf8').trim(); }
  catch { return null; }
}

const samples = [];
let prev = cpu();
let maxLag = 0;
let last = Date.now();
const timer = setInterval(() => {
  const now = Date.now();
  maxLag = Math.max(maxLag, now - last - 200);
  last = now;
  const next = cpu();
  const dt = next.total - prev.total;
  const di = next.idle - prev.idle;
  prev = next;
  samples.push({
    t: now,
    cpuUtilPct: dt > 0 ? Math.round(1000 * (1 - di / dt)) / 10 : null,
    ...mem(),
  });
}, 200);

const started = Date.now();
const child = spawn(command, args, {stdio: 'inherit', env: process.env});
const code = await new Promise(resolve => child.on('exit', resolve));
clearInterval(timer);
const elapsedMs = Date.now() - started;
const utils = samples.map(s => s.cpuUtilPct).filter(v => v != null);
const avail = samples.map(s => s.availableKiB);
const report = {
  label,
  exitCode: code,
  elapsedMs,
  samples: samples.length,
  cpuUtilPctMax: utils.length ? Math.max(...utils) : null,
  cpuUtilPctAvg: utils.length ? Math.round(10 * utils.reduce((a, b) => a + b, 0) / utils.length) / 10 : null,
  memAvailableKiBMin: avail.length ? Math.min(...avail) : null,
  eventLoopLagMsMax: Math.max(0, Math.round(maxLag)),
  cpuStat: throttle(),
};
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log('GENESIS_ENV_SAMPLE', JSON.stringify(report));
process.exit(code ?? 1);
