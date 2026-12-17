"""Boot only the generated CD ISO with native QEMU; do not claim WASM/Genesis."""
import argparse
import hashlib
import json
import os
import tempfile
from pathlib import Path
import re
import shutil
import subprocess
import time

def verify_serial(serial):
    match = re.search(r"(?m)^GENESIS_LINUX_USERSPACE_OK arch=x86_64 pid=1 kernel=([^\s]+)\r?$", serial)
    sequence = [int(x) for x in re.findall(r"(?m)^GENESIS_LINUX_HEARTBEAT sequence=(\d+)\r?$", serial)]
    return match, sequence

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("iso", type=Path)
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--writable", action="store_true")
    args = parser.parse_args()
    iso = args.iso.resolve()
    manifest = iso.with_suffix(".json")
    report = json.loads(manifest.read_text())
    if bool(report.get("writable_probe", False)) != args.writable:
        raise RuntimeError("Fixture and requested writable control disagree")
    image = iso.read_bytes()
    if hashlib.sha256(image).hexdigest() != report["iso_sha256"] or len(image) != report["iso_bytes"]:
        raise RuntimeError("ISO differs from generated manifest")
    qemu = shutil.which("qemu-system-x86_64")
    if not qemu:
        raise RuntimeError("Install qemu-system-x86 for native fixture control")
    serial = iso.with_suffix(".serial.log")
    debug = iso.with_suffix(".qemu.log")
    # Fresh logs: never confuse an earlier run's marker with this guest.
    serial.unlink(missing_ok=True)
    debug.unlink(missing_ok=True)
    argv = [qemu, "-M", "pc", "-m", "256M", "-smp", "1", "-accel", "tcg",
            "-display", "none", "-monitor", "none", "-parallel", "none", "-nic", "none",
            "-no-reboot", "-serial", f"file:{serial}", "-boot", "once=d",
            "-drive", f"file={iso},format=raw,if=ide,index=2,media=cdrom,readonly=on"]
    disk_tmp = tempfile.TemporaryDirectory(prefix="genesis-native-disk-") if args.writable else None
    first = bytes((i*31+73)%256 for i in range(4096))
    second = bytes((i*17+91)%256 for i in range(4096))
    gate = bytes((i*7+33)%256 for i in range(4096))
    gate_sent = False
    if args.writable:
        disk_path = Path(disk_tmp.name)/"scratch.raw"
        with disk_path.open("wb") as disk:
            disk.truncate(1024*1024)
        argv += ["-drive", f"file={disk_path},format=raw,if=ide,index=0,media=disk,cache=none"]
        swap_path = Path(disk_tmp.name)/"swap.raw"
        with swap_path.open("wb") as swap:
            swap.truncate(192*1024*1024)
        argv += ["-drive", f"file={swap_path},format=raw,if=ide,index=1,media=disk,cache=none"]
    # In particular, no -kernel or -initrd bypass of the CD-ROM boot path.
    with debug.open("wb") as log:
        vm = subprocess.Popen(argv, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + args.timeout
            while time.monotonic() < deadline:
                data = serial.read_text(errors="replace") if serial.exists() else ""
                marker, beats = verify_serial(data)
                failure = re.search(r"(?m)^GENESIS_LINUX_PROBE_FAILED[^\r\n]*", data)
                if failure:
                    raise RuntimeError("Guest probe failure: "+failure.group(0))
                writable_done = not args.writable
                if args.writable and "GENESIS_DISK_FIRST_WRITE_OK" in data:
                    if not re.search(r"(?m)^GENESIS_DISK_DEVICE_OK major=\d+ minor=\d+\r?$", data):
                        raise RuntimeError("Native guest did not verify disk device identity")
                    with disk_path.open("r+b", buffering=0) as disk:
                        disk.seek(65536)
                        if disk.read(4096) != first:
                            raise RuntimeError("Native guest first payload differs")
                        if not gate_sent:
                            disk.seek(131072)
                            if disk.read(4096) != bytes(4096):
                                raise RuntimeError("Second payload written before gate")
                            disk.seek(196608)
                            disk.write(gate)
                            os.fsync(disk.fileno())
                            gate_sent = True
                        if "GENESIS_DISK_SECOND_WRITE_OK" in data:
                            disk.seek(131072)
                            if disk.read(4096) != second:
                                raise RuntimeError("Native guest second payload differs")
                            writable_done = bool(re.search(r"(?m)^GENESIS_SWAP_RECOVERED pages=8 faults=[1-9][0-9]*\r?$", data))
                            writable_done = writable_done and bool(re.search(r"(?m)^GENESIS_PRESSURE_VERIFIED bytes=285212672 faults=[1-9][0-9]*\r?$", data))
                            writable_done = writable_done and bool(re.search(r"(?m)^GENESIS_HTTP_READY port=8080 pid=[1-9][0-9]*\r?$", data))
                            writable_done = writable_done and "GENESIS_TUN_READY gen0=10.77.0.1 peer=10.77.0.2 udp=8081" in data
                if writable_done and marker and len(beats) >= 3 and beats[-3:] == list(range(beats[-3], beats[-3]+3)):
                    if vm.poll() is not None:
                        raise RuntimeError("Guest exited before its live heartbeat was validated")
                    report.update(native_control_passed=True, kernel=marker[1], guest_arch="x86_64",
                                  guest_pid=1, heartbeat_sequences=beats[-3:],
                                  writable_native_control_passed=args.writable,
                                  qemu_wasm_booted=False, genesis_storage_booted=False)
                    print("\n".join(data.splitlines()[-30:]))
                    print(json.dumps(report,indent=2))
                    manifest.write_text(json.dumps(report,indent=2)+"\n")
                    print("GENESIS_LINUX_NATIVE_CD_CONTROL_PASSED")
                    return
                if vm.poll() is not None:
                    raise RuntimeError(f"Native QEMU exited ({vm.returncode}) before Linux proof")
                time.sleep(0.25)
            raise RuntimeError("Native CD guest did not reach Linux PID 1 and three heartbeats")
        finally:
            if vm.poll() is None:
                vm.terminate()
                try:
                    vm.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    vm.kill()
                    vm.wait()
            if disk_tmp: disk_tmp.cleanup()
            if not report.get("native_control_passed"):
                print("SERIAL TAIL:", serial.read_text(errors="replace")[-12000:] if serial.exists() else "(no serial log)")
                print("QEMU TAIL:", debug.read_text(errors="replace")[-4000:])

if __name__=="__main__":
    main()
