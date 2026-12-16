"""Boot only the generated CD ISO with native QEMU; do not claim WASM/Genesis."""
import argparse
import hashlib
import json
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
    args = parser.parse_args()
    iso = args.iso.resolve()
    manifest = iso.with_suffix(".json")
    report = json.loads(manifest.read_text())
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
    # In particular, no -kernel or -initrd bypass of the CD-ROM boot path.
    with debug.open("wb") as log:
        vm = subprocess.Popen(argv, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + args.timeout
            while time.monotonic() < deadline:
                data = serial.read_text(errors="replace") if serial.exists() else ""
                marker, beats = verify_serial(data)
                if "GENESIS_LINUX_PROBE_FAILED" in data:
                    raise RuntimeError("Guest reported wrong architecture or PID")
                if marker and len(beats) >= 3 and beats[-3:] == list(range(beats[-3], beats[-3]+3)):
                    if vm.poll() is not None:
                        raise RuntimeError("Guest exited before its live heartbeat was validated")
                    report.update(native_control_passed=True, kernel=marker[1], guest_arch="x86_64",
                                  guest_pid=1, heartbeat_sequences=beats[-3:],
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
            if not report.get("native_control_passed"):
                print("SERIAL TAIL:", serial.read_text(errors="replace")[-12000:] if serial.exists() else "(no serial log)")
                print("QEMU TAIL:", debug.read_text(errors="replace")[-4000:])

if __name__=="__main__":
    main()
