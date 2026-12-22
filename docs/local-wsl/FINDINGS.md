# Diagnostic findings

Recorded on 2026-12-22. Run times below are UTC. The user's local clock is America/Denver. Automated development and GitHub Actions testing are paused.

## Checkpoints

- Build 87: `checkpoint-build-87-ad97` on `52cce2a`
- Build 102: `checkpoint-build-102-ad97` on `08266ca`
- Build 105: `checkpoint-build-105-ad97` on `19c761f`

Build 105, run `51036968978`, passed full acceptance, including `GENESIS_VM_TO_VM_HTTP_PASSED`.

## Isolated pair failure on `45e5ebb`

Run `51047259521` reused the Build 105 QEMU WASM. Attempts 1 through 3 passed. Attempt 4 failed at 12:18:57Z. The server reached heartbeat 125, then `localCpuBytes` stopped at 77369. Capacity repair was already complete and swap RTC outstanding was 0. The client kept booting. The runner reported 4 logical CPUs, 2 cores, and 2 threads per core. The live server had been reniced to +5.

## Build 106 native management failure

Run `51047270067` passed the pair step and provisioning, then failed native management. The solo guest printed `GENESIS_PRESSURE_FULL` at 12:18:36Z, completed 4 capacity reads, and stopped. `localCpuBytes` stayed 52675 until the existing boot deadline. Swap RTC outstanding was 0. This was a guest CPU stall during capacity verification, not a stuck provider reply.

## Scheduling change

Commit `2189005` leaves the live pair server unpinned at normal priority, pins the client to one physical core, and starts the client at nice 5. Full acceptance on the pull request is paused.

Native management regression `51064133864` reused the Build 105 WASM and passed 3 consecutive times.

## Isolated pair regression on `2189005`

Run `51064133830` was allowed to finish. It completed at 13:48:10Z with conclusion failure. The run was not cancelled.

- Input hash matched Build 105, so the job printed `GENESIS_QEMU_WASM_REUSED build-105` and skipped compilation.
- Runner reported `nproc=4`. Topology was `[[0,1],[2,3]]`.
- The server booted first and stayed unpinned.
- At 13:07:33Z the client was pinned to CPUs `2,3` at nice 5.
- The client reached heartbeat 4 at 13:12:22Z. After that, `localCpuBytes` stayed 86186, capacity pending stayed 0, and swap outstanding stayed 0.
- The last client serial still showed `GENESIS_LINUX_HEARTBEAT sequence=4` and `GENESIS_DISK_FIRST_READ_OK sequence=4`. The writable proof never advanced two heartbeats past repair.
- At 13:47:51Z the client sample was classified `guest-cpu-frozen starvation-or-livelock`. Client Chromium remained allowed on CPUs `2,3`. Available memory was about 9356932 KiB.
- The server stayed ACTIVE. At 13:47:48Z its heartbeat was 2252 and its CPU log was still advancing. At failure the server heartbeat was 2268.
- The client instance ended in `ERROR` with heartbeat 0 after the boot wait failed. The job printed `GENESIS_PAIR_REGRESSION_FAILED attempt=1 passed=0`.
- The pair log was retained as artifact `genesis-pair-regression-2`, artifact ID `17553252050`, SHA-256 `3b2cfaab97c8a337a2ab88838b6b4a66e62491c91dd3c923548c7fc9c0b7ace9`. Download: `https://github.com/the1redeye/Genesis/actions/runs/51064133830/artifacts/17553252050`

Leaving the live server unpinned kept that guest running. It did not keep the pinned client guest running. The isolated pair gate is still 0 consecutive passes on `2189005`.

## Runner baseline

The GitHub `ubuntu-24.04` runner used for these jobs reported:

- 4 logical CPUs, 2 physical cores, 2 threads per core. Siblings `0-1` and `2-3`.
- AMD EPYC 7763.
- `cpu.max` unlimited. No cgroup CPU throttling recorded.
- About 16 GB RAM and 3 GB swap. Cgroup memory unlimited. `pids.max` 17436.

Run `51065629273` failed two concurrent standard QEMU WASM Linux guests after 606292 ms. One guest passed. The other stopped at heartbeat 1. No Genesis providers were involved.

Run `51068515821` then passed:

- one standard QEMU WASM guest in 25423 ms
- two concurrent standard QEMU WASM guests in 40715 ms, both with 5 heartbeats
- one and two native QEMU guests in 5206 ms
- two Genesis-backed VMs in 518664 ms, including `GENESIS_VM_TO_VM_HTTP_PASSED`

WebRTC echo median latency was 0.230 ms on the passing baseline. Loopback TCP was about 1598 MB/s. The dual standard WASM control has both failed and passed, so the hosted runner has not shown a reliable dual-guest result.

## Remaining issues

- The isolated pair regression has not passed 10 consecutive times. The completed run on `2189005` failed on attempt 1 because the client guest CPU stopped after heartbeat 4.
- Native management passed 3 consecutive isolated attempts on `2189005`. That does not close the pair stall.
- Full acceptance has not been rerun on `2189005` or `dd3142e`, and it has not passed three consecutive times on one commit.
- The verified Cloudflare Pages ZIP and a stable iPhone URL are not published from the current tree.
- Bootstrap implementation stays in `ROADMAP.md` and has not started.
- iPhone Safari needs HTTPS and cross-origin isolation. The QEMU runtime reserves 2300 MB of WASM memory, which an iPhone may be unable to allocate.

## Pause

No further Genesis runtime changes, GitHub Actions runs, merges, or `main` updates should start until the next instruction. Local setup instructions are in `docs/local-wsl/README.md`.
