#!/usr/bin/env python3
"""Boot one or two native QEMU guests with the acceptance ISO and require heartbeats."""
import argparse, json, subprocess, time
from pathlib import Path

def beats(path):
    if not path.exists():
        return []
    text = path.read_text(errors='replace')
    seq = []
    for line in text.splitlines():
        if line.startswith('GENESIS_LINUX_HEARTBEAT sequence='):
            seq.append(int(line.split('=', 1)[1]))
    return seq

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('iso', type=Path)
    parser.add_argument('--count', type=int, default=1)
    parser.add_argument('--timeout', type=int, default=120)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    guests = []
    started = time.monotonic()
    for index in range(args.count):
        serial = args.report.with_suffix(f'.{index}.serial.log')
        serial.unlink(missing_ok=True)
        argv = [
            'qemu-system-x86_64', '-M', 'pc', '-m', '256M', '-smp', '1', '-accel', 'tcg',
            '-display', 'none', '-monitor', 'none', '-parallel', 'none', '-nic', 'none',
            '-no-reboot', '-serial', f'file:{serial}', '-boot', 'once=d',
            '-drive', f'file={args.iso},format=raw,if=ide,index=2,media=cdrom,readonly=on',
        ]
        guests.append({'serial': serial, 'proc': subprocess.Popen(argv), 'bootMs': None})
    deadline = started + args.timeout
    try:
        while time.monotonic() < deadline:
            ready = 0
            for guest in guests:
                seq = beats(guest['serial'])
                if guest['bootMs'] is None and len(seq) >= 3 and seq[-3:] == list(range(seq[-1] - 2, seq[-1] + 1)):
                    guest['bootMs'] = round((time.monotonic() - started) * 1000)
                if guest['bootMs'] is not None and guest['proc'].poll() is None:
                    ready += 1
            if ready == len(guests):
                break
            time.sleep(0.2)
        else:
            raise SystemExit('native QEMU heartbeat deadline')
        report = {
            'count': args.count,
            'elapsedMs': round((time.monotonic() - started) * 1000),
            'guests': [{'bootMs': g['bootMs'], 'heartbeats': beats(g['serial'])[-5:]} for g in guests],
            'http': 'not available: control guests have no NIC and guest HTTP listens on loopback only',
        }
        args.report.write_text(json.dumps(report, indent=2) + '\n')
        print('GENESIS_ENV_NATIVE_QEMU_PASSED', json.dumps(report))
    finally:
        for guest in guests:
            if guest['proc'].poll() is None:
                guest['proc'].terminate()
                try:
                    guest['proc'].wait(timeout=5)
                except subprocess.TimeoutExpired:
                    guest['proc'].kill()

if __name__ == '__main__':
    main()
