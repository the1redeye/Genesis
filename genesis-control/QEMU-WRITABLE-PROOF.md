# Verified browser QEMU writable storage baseline

GitHub Actions run [49910125963](https://github.com/the1redeye/Genesis/actions/runs/49910125963),
commit `6d665c317c40be72cdbfb0064eedf1496947d190` on
`genesis-v146-build`: native gate and full browser build-and-boot passed.

The actual x86_64 Linux 6.12.11-tinycore64 kernel completed PID 1 on the
Genesis-patched WASM QEMU. The boot ISO and separate writable 1 MiB test
disk travelled through block drivers and the Genesis mailboxes, not local
media files in QEMU's filesystem. In this run:

- 11,994/11,994 ISO mailbox reads succeeded, 11,993 after two ISO-provider
  process deaths; 24,561,664 ISO bytes read after loss.
- The guest issued two writes, 57 reads, and two flushes to the writable disk.
- Before the writable provider loss the guest wrote 4,096 bytes. Two actual
  provider processes were killed (a separate pair from the ISO providers).
- The guest reread all 4,096 bytes from the surviving replica, with direct-read
  sequence advancing from 21 to 23.
- Replica counts went 3 to 1 to 3. After repair, Linux wrote a second
  4,096-byte payload and flushed. Both payloads were verified on all three
  repaired providers. Final disk generation: 3 (includes the test gate).
- The guest's heartbeat advanced past repair to sequence 25.
- CI emitted `GENESIS_QEMU_LINUX_WRITABLE_DISK_PASSED`.

This establishes guest-visible storage failover and repair on one physical
CI host with independent provider processes. It does not establish live
distributed CPU/RAM, VM survival when the browser execution host disappears,
or control-quorum integration. No build artifacts were published.
