# Genesis status

Verified on 2026-12-19. Times below are America/Denver.

## Full acceptance milestone

Tag `full-acceptance-ad97` points at `ec0e7a1` and is on the remote.

The preserved runtime is `genesis-qemu/milestones/full-acceptance/`.
WASM SHA-256 `e6978b434e795deb02baba98d16ad3cb223260737167791e32b32bbd4969501e`.
`sha256sum -c SHA256SUMS` passed for the WASM, worker, `out.js`, JSON, log, manifest, and source snapshot.

The passing command was `node smoke/browser-test.cjs --linux-iso --socket-peers --distributed`.
Soak was 156876 ms. RAM replicas went from 3 to 5. Provider 1 executed 8743 translation blocks.
The guest did not reboot. Peers in that run were simulated.

The earlier soak WASM remains unchanged:
`031e6d926fb653bbd82fb2aa6bd941d6f4d5219e79918c1032cc656c247e624c`.
Those soak binaries are now committed beside the soak logs.

## GitHub Build 53

Run `50540904225` on `5e9f522` failed.

The step `Boot Linux on Genesis RAM and CPU providers and survive provider loss` succeeded.
The next step, `Fetch two HTML pages between live Linux guests over private WebRTC TCP`, failed because a duplicate client start returned 403 `Project instance quota reached` where the test expects 409.

The quota check now yields to a fleet slot conflict. A free slot still returns 403 when the project quota is already used.
`node genesis-qemu/cloud/test-service.cjs` printed `GENESIS_FLEET_QUOTA_CONFLICT_PASSED` and `GENESIS_QUOTA_STILL_ENFORCED`.
The acceptance test was not weakened.

The fix is on `cursor/machine-init-stall-ad97` at `5066aee`. GitHub acceptance for that commit has not finished. The pull request is not merged.

## Phone package

`python3 genesis-qemu/pages/pack.py` wrote `genesis-qemu/build-output/pages`.
No file exceeds 25 MiB. The largest file is the Linux ISO at 24555520 bytes.
The packed WASM hash matches the full acceptance binary.
The preview at `http://127.0.0.1:8788/` serves COOP/COEP headers.

This package is not deployed to Cloudflare Pages. The compiled QEMU runtime reserves 2300 MB of WASM memory.

## Console and viewer

The Linux console shows the terminal, heartbeat, CPU owner, provider block counts, RAM fills and commits, storage reads, and controls for simulated provider disconnect and replacement.

Closing and reopening the viewer did not stop the host-owned guest.
`GENESIS_VIEWER_REOPEN_PASSED` recorded heartbeat 218, then 221 while the viewer was closed, with replacement provider 1 still executing.

A static phone tab owns its own guest. Closing that tab stops that guest.

## Physical devices

`node genesis-qemu/devices/test-remote.mjs` stored RAM shards, a CPU checkpoint, and a storage object in separate processes reached at `172.30.0.2`.
RAM loss and repair still returned the committed page.
UDP discovery found the local announcer.
Enrollment ignored a client `physical: true` claim from this host.
`physicalNetworkPeers` was false.

No foreign provider answered discovery on this network. QEMU guest execution still uses simulated providers on one device. Remote CPU execution is refused until that device runs a QEMU provider.
