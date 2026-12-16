# Genesis V146 QEMU ISO protocol acceptance

This build branch contains the candidate read-only Genesis ISO block driver for the pinned ktock/qemu-wasm 8.2.0 fork (0ef7b4e2814b231705d8371dd7997f5b72e70baf). The public upstream baseline has already passed an actual x86 BIOS/ISO boot (Actions run 49814647913). This workflow compiles the patched QEMU and attempts the guest boot via the Genesis ISO URI and WebAssembly worker mailbox, without copying the ISO into QEMU's filesystem.

Two acceptance modes use a five-provider fixture with three verified replicas. Both require guest-written proof, loss of two replicas after the first actual read, a subsequent read from the survivor, and repair to three replicas. Socket mode terminates two actual provider OS processes and uses actual loopback HTTP connections; all providers are on one physical runner. Neither mode proves distributed CPU or RAM, WebRTC, production membership or consensus, or VM viewer independence.

The workflow uses the standard public GitHub-hosted Linux runner and keeps logs only. No build binaries, caches, account credentials, or the full V145 application are committed.

Run locally from this directory with Docker, Git, Python, Node, binutils, xorriso, and Playwright prerequisites:

```sh
bash native-test/run.sh
node overlay/test_iso_v144.cjs
node overlay/test_mailbox.cjs
node overlay/test_mailbox.cjs --wasm
node overlay/test_socket_peers.cjs
node smoke/test_socket_harness.cjs
bash build-qemu.sh
bash smoke/make-iso.sh
npm install --no-save --package-lock=false playwright@1.52.0 xterm@5.3.0 xterm-pty@0.10.1
npx playwright install --with-deps chromium
node smoke/browser-test.cjs
node smoke/browser-test.cjs --socket-peers
```
