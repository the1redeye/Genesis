# Genesis V146 QEMU ISO protocol acceptance

[Local Linux instance service and viewer](cloud/README.md)

This build branch contains the candidate read-only Genesis ISO block driver for the pinned ktock/qemu-wasm 8.2.0 fork (0ef7b4e2814b231705d8371dd7997f5b72e70baf). The public upstream baseline has already passed an actual x86 BIOS/ISO boot (Actions run 49814647913). This workflow compiles the patched QEMU and attempts the guest boot via the Genesis ISO URI and WebAssembly worker mailbox, without copying the ISO into QEMU's filesystem.

A separate local-ISO control attempts to boot the identical guest image on the patched binary (not a Genesis acceptance result). The Genesis tests explicitly select the read-only Genesis protocol underneath the raw format and record bounded C driver and terminal diagnostics.

Two acceptance modes use a five-provider fixture with three verified replicas. Both require guest-written proof, loss of two replicas after the first actual read, a subsequent read from the survivor, and repair to three replicas. Socket mode terminates two actual provider OS processes and uses actual loopback HTTP connections; all providers are on one physical runner. Neither mode proves distributed CPU or RAM, WebRTC, production membership or consensus, or VM viewer independence.

The initial V146 acceptance run 49839541179 compiled successfully and passed the bridge regressions but both real browser attempts timed out before any successful Genesis media reads. No storage failover boot was proven by that run.

Run 49897829479 (attempts 1 and 2) passed the bridge regressions but Docker Hub refused authorization for the upstream external Dockerfile frontend before QEMU compilation. The public CI configuration now uses isolated anonymous Docker credentials. If the exact frontend authorization error recurs, the build retries once using built-in BuildKit, preserving every build instruction and pinned dependency version. Neither failed attempt ran the browser acceptance tests.

Independent Chromium probe 49900093791 reproduced the browser failure without QEMU: direct Worker messaging woke the blocked shared-memory waiter, but both immediate and warmed BroadcastChannel messages timed out. The real mailbox returned -110 and the host received zero requests. The browser driver now sends its request directly to the owning Worker listener and uses the same validated storage read handler; Node tests retain their existing BroadcastChannel route. Chromium run 49900770913 passed the independent direct mailbox regression. Actual compiled QEMU run 49900770843 then produced the guest-written `GENESIS_V146_BOOTED` marker in both Genesis modes. Socket mode killed two real provider processes, recorded five successful QEMU media reads (four after loss, all from provider-2), and contained no local ISO. CI still failed: the acceptance script referenced a block-scoped `hash` during replica repair, so no completed repair proof was recorded. This revision fixes that scope error and tests the real harness control flow using a mock QEMU module (not a guest execution proof).

The Linux fixture control run 49902093001 booted the derived x86_64 Tiny Core CD natively to PID 1 and three guest heartbeats. Browser run 49902545486 verified all 24,553,472 image bytes through the real C/WASM mailbox after two real process terminations, then restored all three replicas. Those runs alone do not demonstrate actual Linux guest execution through the Genesis driver.

The next full QEMU workflow additionally constructs and verifies the Linux CD, checks the exact CD in native and patched browser QEMU, and boots it in browser QEMU through the read-only Genesis ISO driver. Linux runs require the guest-emitted x86_64/PID-1/kernel proof, at least three uninterrupted heartbeat lines while only one replica remains, repair to three replicas, and two additional guest heartbeats after repair completes. No local ISO or separate kernel/initramfs is mounted in the Genesis case. The fixture is an instrumented Tiny Core userspace, not a complete production operating system. The Linux QEMU acceptance remains pending until CI records a passing run.

The workflow uses the standard public GitHub-hosted Linux runner and keeps logs only. No build binaries, caches, account credentials, or the full V145 application are committed.

Run locally from this directory with Docker, Git, Python, Node, binutils, xorriso, and Playwright prerequisites:

```sh
bash native-test/run.sh
node overlay/test_iso_v144.cjs
node overlay/test_mailbox.cjs
node overlay/test_mailbox.cjs --wasm
node overlay/test_direct_mailbox.cjs
node overlay/test_socket_peers.cjs
node smoke/test_socket_harness.cjs
node smoke/test_boot_proof.mjs
bash build-qemu.sh
bash smoke/make-iso.sh
npm install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1
npx playwright install --with-deps chromium
node smoke/browser-test.cjs --local-control
node smoke/browser-test.cjs
node smoke/browser-test.cjs --socket-peers
# Install cpio, isolinux, syslinux-common, and qemu-system-x86 for Linux fixture control.
bash ../tests/linux-iso/prepare.sh build-output/smoke
python3 ../tests/linux-iso/native-control.py build-output/smoke/genesis-linux.iso
node smoke/browser-test.cjs --linux-iso --local-control
node smoke/browser-test.cjs --linux-iso --socket-peers
```

## Writable disk follow-on

Run 49904999738 passed actual Linux CD boot through the Genesis ISO driver:
11,814 successful reads, 11,813 after two provider processes terminated,
zero mailbox failures, replica count 3 to 1 to 3, and Linux PID-1 heartbeat
3 before repair, 21 at completion, and 23 after. No guest restart was needed.

The next build also links the separate `genesis-disk` protocol candidate from
`genesis-storage/qemu/` and adds a native-verified instrumented Linux fixture
that performs real aligned direct disk writes, flushes and reads. The combined
test proves post-loss reads and resumed guest writes only if its entire
acceptance passes. This new full-build proof is pending; see
`genesis-storage/README.md` for the protocol's current limits.

Local run after building both drivers and preparing the writable fixture:

```sh
bash ../tests/linux-iso/prepare.sh build-output/writable --writable
python3 ../tests/linux-iso/native-control.py build-output/writable/genesis-linux.iso --writable
node smoke/browser-test.cjs --linux-iso --socket-peers --writable-disk
```
