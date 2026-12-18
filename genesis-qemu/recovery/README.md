# Genesis native Linux recovery test

Run from this directory on Linux with Node 24, Python 3.11+, GCC with static libc, cpio, QEMU 10 x86 system emulator with SeaBIOS and a readable x86-64 kernel with initramfs, serial console and procfs support. No KVM or root required.

    export GENESIS_KERNEL=/absolute/path/to/vmlinuz
    node test-console.cjs

Use bash run.sh for the Linux-only test. GENESIS_QEMU_DATA optionally selects a QEMU firmware directory. Keep the same QEMU build and machine configuration during recovery.

The test backend uses the existing project runtime and pool to reserve the fixed 1 CPU, 256 MiB profile. Two simulated capacity offers share one physical host. A native QEMU process boots a diskless Linux guest. Its PID 1 reads the kernel boot UUID and prints a memory counter. After detaching the console and removing one offer, the supervisor pauses the guest, saves a migration stream, resumes it, then deliberately kills QEMU after at least three more ticks. It waits for the old process to die before restoring a new process. A fresh console checks the project, VM, reservation and guest identity while the replacement is running. Cleanup stops the guest and removes all temporary files.

Recovery time starts immediately before SIGKILL and includes process exit, stream hash verification, replacement launch and observation of the first restored tick. It excludes checkpoint creation and failure detection. Replayed ticks measure rollback. Do not use this for externally visible writes without a commit and replay strategy.

The supervisor, pool and local checkpoint survive throughout. This is a test adapter, separate from the browser launch backend. It does not recover the host, an external disk, an active socket or a distributed controller. It does not prove continuous execution. Next work is to bound rollback and protect acknowledged changes across worker loss.
