"""Single-host Linux execution recovery using a private QEMU migration stream."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import select
import subprocess
import sys
import time

root = Path(sys.argv[1])
os.chdir(root)
clock = time.monotonic


def require(ok, detail):
    if not ok:
        raise RuntimeError(str(detail))


def until(check, seconds=40):
    deadline = clock() + seconds
    while clock() < deadline:
        result = check()
        if result:
            return result
        time.sleep(.015)
    raise TimeoutError(check)


def digest(path):
    with open(path, 'rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


class Worker:
    def __init__(self, number, restoring=False):
        self.log = Path(f'serial{number}')
        cmd = ['qemu-system-x86_64', '-accel', 'tcg', '-cpu', 'max',
               '-m', '256M', '-smp', '1', '-nodefaults', '-no-reboot',
               '-display', 'none', '-serial', 'file:' + str(self.log),
               '-qmp', 'stdio',
               '-kernel', os.environ['GENESIS_KERNEL'], '-initrd', 'initrd',
               '-append', 'console=ttyS0 quiet panic=1 rdinit=/init']
        if os.getenv('GENESIS_QEMU_DATA'):
            cmd += ['-L', os.environ['GENESIS_QEMU_DATA']]
        if restoring:
            cmd += ['-incoming', 'defer']
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
        self.io = self.proc.stdout
        try:
            require('QMP' in json.loads(self.io.readline()), 'QMP unavailable')
            self.command('qmp_capabilities')
        except BaseException:
            self.close()
            raise

    def alive(self):
        require(self.proc.poll() is None, 'QEMU exited unexpectedly')
        return True

    def command(self, name, **args):
        self.proc.stdin.write(json.dumps({'execute': name, 'arguments': args}).encode()+b'\n')
        while True:
            require(select.select([self.io], [], [], 15)[0], "QMP timeout")
            reply = json.loads(self.io.readline())
            if 'event' not in reply:
                require('return' in reply, reply)
                return reply['return']

    def ticks(self):
        return [(u, int(n)) for u, n in re.findall(
            r'GENESIS_TICK ([a-f0-9-]{36}) (\d+)\r?\n', self.log.read_text(errors='replace'))]

    def wait_ticks(self, count):
        until(lambda: self.alive() and len(self.ticks()) >= count)

    def migrate(self, incoming=False):
        self.command('migrate-incoming' if incoming else 'migrate', uri='file:state')
        def done():
            info = self.command('query-migrate')
            require(info.get('status') not in ('failed', 'cancelled'), info)
            return info.get('status') == 'completed'
        until(done)

    def close(self):
        if self.proc.poll() is None:
            self.proc.kill()
        self.proc.wait(timeout=10)
        if hasattr(self, 'io'):
            self.io.close()
        self.proc.stdin.close()


def report(phase, worker):
    if os.getenv('GENESIS_SUPERVISED'):
        boot, tick = worker.ticks()[-1]
        print(json.dumps(dict(phase=phase, bootId=boot, tick=tick, pid=worker.proc.pid)), flush=True)
        require(sys.stdin.readline().strip() == 'continue', 'host disconnected')


def run():
    source = Worker(1)
    try:
        source.wait_ticks(6)
        report("active", source)
        source.command('stop')
        source.migrate()
        checkpoint = source.ticks()[-1]
        fingerprint = digest('state')
        source.command('cont')
        source.wait_ticks(len(source.ticks()) + 3)
        start = clock()
        source.proc.kill()
        require(source.proc.wait(timeout=10) == -signal.SIGKILL, 'worker did not die')
        last = source.ticks()[-1]
    finally:
        source.close()
    require(digest('state') == fingerprint, 'checkpoint changed')
    replacement = Worker(2, True)
    try:
        replacement.migrate(True)
        if not replacement.command('query-status')['running']:
            replacement.command('cont')
        replacement.wait_ticks(1)
        latency = round((clock()-start)*1000)
        replacement.wait_ticks(last[1]-checkpoint[1]+5)
        ticks = replacement.ticks()
        require('GENESIS_INIT' not in replacement.log.read_text(), 'guest reboot')
        require(source.proc.pid != replacement.proc.pid, 'worker PID reused')
        require(last[0] == checkpoint[0] and last[1] > checkpoint[1], 'no progress before loss')
        for i, tick in enumerate(ticks, 1):
            require(tick == (checkpoint[0], checkpoint[1]+i), tick)
        report("restored", replacement)
        print(json.dumps(dict(result='GENESIS_LINUX_CHECKPOINT_PASSED',
            bootId=checkpoint[0], workers=[source.proc.pid, replacement.proc.pid],
            checkpoint=checkpoint[1], lastBeforeKill=last[1], firstRestored=ticks[0][1],
            final=ticks[-1][1], replayedTicks=last[1]-checkpoint[1],
            recoveryMs=latency, checkpointBytes=Path('state').stat().st_size)))
    finally:
        replacement.close()


if __name__ == '__main__':
    try:
        run()
    except Exception:
        for log in root.glob('serial*'):
            print(log.read_text(errors='replace')[-900:], file=sys.stderr)
        raise
