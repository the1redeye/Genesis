#!/usr/bin/env bash
# Record the GitHub runner limits that Genesis acceptance actually runs under.
set -euo pipefail
out="${1:?usage: measure-host.sh OUTPUT_JSON}"
python3 - "$out" <<'PY'
import json, os, pathlib, subprocess, time
out = pathlib.Path(__import__('sys').argv[1])

def read(path):
    try:
        return pathlib.Path(path).read_text().strip()
    except Exception as exc:
        return f'unavailable: {exc}'

def cgroup_dir():
    rel = '0::/'
    for line in pathlib.Path('/proc/self/cgroup').read_text().splitlines():
        if line.startswith('0::'):
            rel = line.split(':', 2)[2]
    return pathlib.Path('/sys/fs/cgroup') / rel.lstrip('/')

def cgroup_value(name):
    current = cgroup_dir()
    root = pathlib.Path('/sys/fs/cgroup')
    while True:
        path = current / name
        if path.exists():
            return path.read_text().strip()
        if current == root:
            return 'unavailable'
        current = current.parent

def cpu_stat():
    line = pathlib.Path('/proc/stat').read_text().splitlines()[0].split()
    vals = list(map(int, line[1:]))
    idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
    return sum(vals), idle

mem = {}
for line in pathlib.Path('/proc/meminfo').read_text().splitlines():
    key, value = line.split(':', 1)
    mem[key] = value.strip()

cgroup = {
    'path': str(cgroup_dir()),
    'cpu.max': cgroup_value('cpu.max'),
    'cpu.stat': cgroup_value('cpu.stat'),
    'cpuset.cpus.effective': cgroup_value('cpuset.cpus.effective'),
    'memory.max': cgroup_value('memory.max'),
    'memory.current': cgroup_value('memory.current'),
    'memory.swap.max': cgroup_value('memory.swap.max'),
    'pids.max': cgroup_value('pids.max'),
}
# First CPU sample, then a 1s window for utilization and a timer-lag sample.
total1, idle1 = cpu_stat()
start = time.monotonic()
time.sleep(1)
lag_ms = (time.monotonic() - start - 1) * 1000
total2, idle2 = cpu_stat()
dt, di = total2 - total1, idle2 - idle1
util = None if dt <= 0 else round(100 * (1 - di / dt), 2)

def cmd(args):
    try:
        return subprocess.check_output(args, text=True, stderr=subprocess.STDOUT).strip()
    except Exception as exc:
        return f'unavailable: {exc}'

report = {
    'nproc': os.cpu_count(),
    'lscpu': cmd(['lscpu']),
    'lscpu_e': cmd(['lscpu', '-e']),
    'thread_siblings': {
        p.parents[1].name: read(p)
        for p in sorted(pathlib.Path('/sys/devices/system/cpu').glob('cpu[0-9]*/topology/thread_siblings_list'))
    },
    'meminfo': {k: mem.get(k) for k in ('MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree')},
    'swaps': cmd(['swapon', '--show']),
    'cgroup': cgroup,
    'ulimit_u': cmd(['bash', '-lc', 'ulimit -u']),
    'pid_max': read('/proc/sys/kernel/pid_max'),
    'threads_max': read('/proc/sys/kernel/threads-max'),
    'idle_cpu_util_pct': util,
    'sleep_1s_lag_ms': round(lag_ms, 3),
    'loadavg': list(os.getloadavg()),
}
out.write_text(json.dumps(report, indent=2) + '\n')
print('GENESIS_ENV_HOST', json.dumps({
    'nproc': report['nproc'],
    'siblings': report['thread_siblings'],
    'mem': report['meminfo'],
    'cpu_max': cgroup['cpu.max'],
    'memory_max': cgroup['memory.max'],
    'swap': report['meminfo'].get('SwapTotal'),
    'pids_max': cgroup['pids.max'],
    'lag_ms': report['sleep_1s_lag_ms'],
}))
PY
