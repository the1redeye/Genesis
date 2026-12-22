# Genesis status

Verified on 2026-12-22. Times below are America/Denver unless a line says UTC.

Automated development and GitHub Actions testing are paused. The isolated pair regression on `2189005`, run `51064133830`, was allowed to finish. It failed at 13:48:10Z UTC on attempt 1. The job reused the Build 105 QEMU WASM. The client was pinned to CPUs 2,3 at nice 5, reached heartbeat 4 at 13:12:22Z UTC, then `localCpuBytes` stayed 86186 until the existing writable boot deadline. Capacity pending and swap outstanding were 0. The server stayed ACTIVE and reached heartbeat 2268. The pair log is artifact `genesis-pair-regression-2`. Native management run `51064133864` passed 3 consecutive times. Baseline run `51068515821` on `dd3142e` passed the runner controls and one Genesis pair, while the earlier dual standard WASM control on run `51065629273` failed. The pair stall is not fixed. Full acceptance, the Pages ZIP, and the iPhone URL remain unpublished from this tree. Local WSL2 setup instructions are in `docs/local-wsl/README.md`. Findings are in `docs/local-wsl/FINDINGS.md`. `main` was not modified.

Build 105, run `51036968978`, passed every acceptance step on `19c761f`, including `GENESIS_VM_TO_VM_HTTP_PASSED`, writable recovery, provisioning, native management, and the Cloudflare Pages ZIP. The pair server reached heartbeat 36, the client was pinned to CPUs 2,3, the live server was reniced, and both guests completed the private HTTP exchange. That pass does not close the intermittent pair stall. Tag `checkpoint-build-102-ad97` is on `08266ca`. Tag `checkpoint-build-87-ad97` remains on `52cce2a`.

Build 105, run `51036968978`, is preserved as tag `checkpoint-build-105-ad97` on `19c761f`.

The isolated pair regression on `45e5ebb`, run `51047259521`, reused the Build 105 QEMU WASM and passed attempts 1 through 3. Attempt 4 failed at 12:18:57Z. The server reached heartbeat 125, then its CPU log stopped at 77369 bytes. Capacity repair was already complete and no swap RTC request was outstanding. The client kept booting. The runner reported 4 logical CPUs, 2 cores, and 2 threads per core. The live server had been reniced to +5.

Build 106, run `51047270067`, passed the pair step and provisioning, then failed native management. The solo guest printed `GENESIS_PRESSURE_FULL` at 12:18:36Z, completed 4 capacity reads, and then stopped. `localCpuBytes` stayed 52675 and the serial stayed at `GENESIS_PRESSURE_FULL` until the existing boot deadline. Swap RTC outstanding was 0. This solo freeze is a guest CPU stall during capacity verification, not the same dual-guest scheduling stall.

The pair failure is isolated in `.github/workflows/genesis-pair-regression.yml`. Native management is isolated in `.github/workflows/genesis-native-regression.yml`. Both reuse the Build 105 QEMU WASM unless QEMU source or build configuration changes. The pair workflow still requires 10 consecutive `GENESIS_VM_TO_VM_HTTP_PASSED` results. Managed guests log host thread state, capacity reads, and swap RTC outstanding counts. Boot deadlines and heartbeat requirements are unchanged. Full acceptance on the pull request stays paused until the isolated pair test passes 10 consecutive times. `main` stays unchanged.

## GitHub acceptance

Checkpoint tag `checkpoint-c7ee01e-ad97` points at `c7ee01e`. The earlier tag `checkpoint-18502eb-ad97` is unchanged.
`main` was not modified.

Build 77 failed OpenStack because an RTC peer closed mid RAM phase-0 write (`rejectAll` / `RTC peer closed`). The provider used to hard-close when busy exceeded 16, and the client had no reconnect path for unexpected drops.
Build 78 failed OpenStack after ISO replica repair returned at heartbeat 25: post-repair heartbeats never cleared `requireRepairHeartbeat`, so the writable probe stayed at `boot` until the 40-minute deadline. Capacity and swap recovery still passed on that run.

Fixes now in tree:
- RTC peers auto-reconnect, retain provider shard maps, and replay outstanding requests.
- Provider busy replies with an error frame instead of tearing down the channel.
- ISO `repairBoot` yields during the copy and runs cooperatively with guest heartbeats.
- `GENESIS_REPAIR_PROGRESS` logs repair phase, heartbeats, outstanding RTC state, and capacity pending slots.
- Laptop/iPhone join URLs use `?machine=laptop|iphone&physical=1`; `devices/test-physical-failover.mjs` waits for that pair.

Build 87, run `50808795272`, passed every acceptance step on `52cce2a`. That tree is preserved as tag `checkpoint-build-87-ad97`. PR #3 is an ancestor of PR #4, so the standalone branch already contains the Pages ZIP, RTC reconnect, and remote-hardware recovery changes. Run `50858056466` on `caf86ff` passed standalone hot-add, distributed recovery, writable repair, provisioning, and native management, then failed the pair step. The server guest reached heartbeat 129 and then stopped while the client was still booting, and the managed monitor reported `Managed guest heartbeat stalled`. Run `50866791246` on `429ff95` passed the pair step, then failed the distributed CPU/RAM step. After the replacement CPU provider took over, dirty RAM writeback command 1 stayed unconsumed for 20 seconds. The guest browser now rebroadcasts the fabric command buffer while it waits, so a provider that started before its command listener was ready can still receive the writeback. The 20-second writeback requirement is unchanged. Run `50876260329` on `9ac3e6d` failed before any Genesis check because `apt-get update` received 403 from the unused Microsoft package source. Run `50876673900` on `80744a2` passed the native writable gate and the distributed CPU/RAM step, then failed the pair step. The server guest reached heartbeat 92 and then stopped while the client was still starting, and the managed monitor reported `Managed guest heartbeat stalled at 92`. The guest browser now also disables intensive wakeup throttling and keeps the managed page in front. The 60-second heartbeat requirement is unchanged. Run `50889495595` on `3692ac5` passed the pair step, writable recovery, provisioning, and native management. It failed PID 1 repair because a kernel clocksource message landed on the same serial line as heartbeat 6, and it failed distributed recovery because dirty RAM writeback command 1 stayed unconsumed after the replacement CPU provider started. A complete heartbeat sequence number still counts when kernel text follows it on the same line, and the console now writes each fabric command to every published command buffer. Skipped or restarted heartbeats are still rejected, and the 20-second writeback requirement is unchanged. Run `50898206067` on `b8d55f7` passed the native writable gate, standalone boot, PID 1 repair, distributed CPU/RAM recovery, writable recovery, provisioning, and native management. It failed the pair step: the client guest reached `GENESIS_PRESSURE_BEGIN` and then wrote only 7920 capacity slots before the 40-minute boot deadline, while the already-running server stayed healthy at heartbeat 2172. Run `50915703733` on `4fd24db` kept the guest page in front during boot wait and still failed the pair step: the client never reached userspace, ISO repair never completed, and `localCpuTail` stopped advancing while the browser kept polling for the full deadline. Two concurrent QEMU-wasm guests on shared CPUs can freeze one guest. Paired managed launches now pin server and client to disjoint CPU pairs with `taskset` when the host has at least four cores. The boot deadline is unchanged. Run `50932001808` on `3b3d8a7` passed every acceptance step, including the pair step and the Cloudflare Pages ZIP (`genesis-bz8-pages`). That is consecutive green 1 of 3. Run `50939612950` on `476a796` passed every acceptance step again, including `GENESIS_VM_TO_VM_HTTP_PASSED`, distributed recovery, native management, and the Cloudflare Pages ZIP. That is consecutive green 2 of 3. Run `50946450255` on `bcd20f1` passed the native writable gate, standalone boot, PID 1 repair, and distributed CPU/RAM recovery, then failed the pair step. The server guest reached heartbeat 38, the client never reached userspace, and `localCpuBytes` froze at 41236 while the serial stayed in kernel start. Each paired guest was pinned to two cores, but the wasm runtime still prestarted four QEMU pthreads, which can stall MTTCG on that pin. Paired guests now keep the two-core pin and start a two-worker pthread pool. The boot deadline is unchanged. Consecutive green count resets to 0. Run `50957604699` on `4227730` then froze the pair server itself after `GENESIS_PRESSURE_FULL`, before the client started: `localCpuBytes` stopped at 69639 and heartbeats never began. The two-worker pool is reverted. The first paired guest now boots unpinned with the original four-worker pool; just before the client starts, the live server is pinned to CPUs 0,1 and the client is pinned to CPUs 2,3. The boot deadline is unchanged. Run `50966956018` on `98b726b` booted the pair server to heartbeat 43, then failed within a minute of starting the client: re-pinning the live server made the managed monitor report `Managed guest heartbeat stalled at 45`. Live guests are no longer re-pinned. Each paired slot is pinned at spawn again, and the four-worker pool stays in place. The 60-second heartbeat requirement is unchanged. Run `50975894847` on `79afc7d` then froze the pair server after `GENESIS_LINUX_USERSPACE_OK` and `GENESIS_DISK_DEVICE_OK`: `localCpuBytes` stopped at 44148 and no heartbeat followed. The server now boots unpinned. Only the client is pinned, to CPUs 2,3, at spawn. The boot deadline is unchanged. Run `50984407850` on `2303168` booted the unpinned pair server to heartbeat 43, then the client stayed in initrd load with `localCpuBytes` stopped at 11174, and the server heartbeat stalled at 166. Both paired slots are pinned at spawn again, and paired Chromium launches limit renderer processes and raster threads so those browsers do not overrun the two-core pin. The boot deadline and 60-second heartbeat requirement are unchanged. Run `50995551738` on `08266ca` passed every acceptance step, including `GENESIS_VM_TO_VM_HTTP_PASSED`, distributed recovery, native management, and the Cloudflare Pages ZIP. That is consecutive green 1 of 3. Run `51003469926` on `01127f1` failed the pair step. The pair server reached `GENESIS_PRESSURE_BEGIN`, wrote 14475 capacity slots, then `localCpuBytes` froze at 51707 with heartbeats still 0 and replica repair unfinished. Capacity writes now yield every fourth batch so the pinned QEMU workers can keep the guest moving. The boot deadline is unchanged. Consecutive green count resets to 0. Run `51021507406` on `722f201` then froze the pair server during kernel start: `localCpuBytes` stopped at 22476 before userspace. The pair server now boots unpinned. Only the client is pinned, to CPUs 2,3. When the client starts, the live server is reniced without changing its CPU affinity. The boot deadline and 60-second heartbeat requirement are unchanged. Physical peer failover without a guest reboot is not proven yet. `main` stays unchanged.

Standalone local boot is covered by `node devices/test-standalone.mjs`. The guest boots from local assets with no tracker, then discovery starts, authenticated peers are hot-added, and the same guest returns to standalone operation after those peers leave. Same-host peers in that test are not physical devices.

The phone deployment for this milestone is `https://sitemap-moss-freebsd-climbing.trycloudflare.com/smoke/index.html?guest=linux&providers=standalone`. A desktop browser boot through that HTTPS URL reached Linux heartbeat 3 with no peers. The QEMU runtime still reserves 2300 MB of WASM memory, which an iPhone may be unable to allocate.

Physical join (America/Denver, tunnel live):
- laptop: `https://attraction-practitioner-recipe-present.trycloudflare.com/devices/provider.html?machine=laptop&physical=1&region=west`
- iPhone: `https://attraction-practitioner-recipe-present.trycloudflare.com/devices/provider.html?machine=iphone&physical=1&region=east`

`node smoke/browser-test.cjs --linux-iso --socket-peers --distributed` passed earlier on the local runtime with `GENESIS_QEMU_LINUX_POST_CPU_RAM_RECOVERY_PASSED`.
Same-host browser RAM failover still passes and stays non-physical.

Build 76, run `50698890960`, passed every acceptance step on `0be134b`. Discovery and browser RAM failover passed. The distributed Linux boot printed `GENESIS_QEMU_LINUX_POST_CPU_RAM_RECOVERY_PASSED`: commits rose from 24406 to 24675, provider fills rose from 35743 to 36240, and the heartbeat advanced from 118 to 130 without a reboot. The pair test printed `GENESIS_VM_TO_VM_HTTP_PASSED`. The Cloudflare Pages ZIP was retained as artifact `genesis-bz8-pages`.

Build 75, run `50695799850`, failed on `c7ee01e` in the WebRTC RAM preflight after that preflight had already printed `GENESIS_RTC_RAM_PASSED`. The same preflight passed locally four times. The later Build 76 passed that step.

Build 74, run `50695427392`, failed on `193d29b` because the discovery test ran before Playwright was installed. The discovery test now runs after the browser dependencies are installed.

Build 73, run `50617940469`, failed on `18502eb` in the pair step. The client guest reached the memory-pressure fill and then hit the boot deadline.

Build 72, run `50611773337`, failed on `ca298ad`.
The distributed Linux boot passed. The pair test then stopped because the server guest heartbeat stalled at 151 while the client guest was still booting. The later provision test failed because a WebRTC peer did not answer its nonce. The OpenStack provision in that same run passed.
`node cloud/test-pair.cjs` passed locally: `GENESIS_VM_TO_VM_HTTP_PASSED`.
`node cloud/test-linux.cjs` passed locally: `GENESIS_LINUX_PROVISIONING_PASSED`.
The 60-second heartbeat check and the nonce check were not weakened.

Build 65, run `50560070619`, passed every acceptance step on `67c2660`.
The pull request was then merged into `genesis-v146-build` as `26ad0fd`.
`main` was not modified.
The cancelled push runs on the pull request branch were concurrency cancellations, not failed acceptance steps.
Build 53 remains the earlier failure: the distributed boot passed, and the pair test returned a quota error instead of a fleet conflict. That ordering is fixed.

Build 66 on the merge commit `26ad0fd` was cancelled during the QEMU compile. Pull request 2 started another acceptance run, and the workflow used one concurrency group for every branch, so the new run cancelled the merge run. The concurrency group is now per branch. Build 66 still needs a re-run. Build 65 remains the last completed acceptance pass.

Tags `full-acceptance-ad97`, `linux-pid1-soak-ad97`, and `recovery-linux-soak-0911` are unchanged.

## Phone package

The upload ZIP is built from `genesis-qemu/build-output/pages`.
No file exceeds 25 MiB. The live site `genesis-bz8.pages.dev` was still serving the older phone test that keeps CPU and RAM local.
The new package opens the distributed Linux console. The QEMU runtime reserves 2300 MB of WASM memory.
The verified ZIP is published at `https://github.com/the1redeye/Genesis/releases/download/genesis-bz8-pages-65/genesis-bz8-pages.zip`.
Its SHA-256 is `e88a026189de4a3102caf05986da3ad362abf4b75e2e9d18f97370014581aa02`. The largest extracted file is the Linux ISO at 24555520 bytes.

## Remote RAM

`node genesis-qemu/devices/test-remote-fabric.mjs` stored and repaired a guest page on seven provider processes and allowed the Pages origin through CORS.
Those processes ran on this host, so `physicalNetworkPeers` stayed false.
CPU execution remains on the machine running QEMU.

`node genesis-qemu/devices/test-remote-hardware.mjs` replicated a CPU checkpoint across provider processes, restored it after one provider stopped, and read a storage object from a surviving provider. The replacement CPU process refused guest execution because it is not running QEMU.
A new client can now read the stored CPU epoch from the provider, so a replacement host can restore a checkpoint it did not commit itself. Provider replacement keeps the replacement origin in the enrollment directory.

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

The quota fix is on `cursor/machine-init-stall-ad97`. GitHub acceptance run `50548333792` did not finish. The regression step hung after `devices/test-remote.mjs` tried to bind `172.30.0.2`, which the runner does not have. The agent exited, and the test waited for a startup line until the 120-minute job timeout cancelled the run. The pull request is not merged.

## Phone package

`python3 genesis-qemu/pages/pack.py` wrote `genesis-qemu/build-output/pages`.
No file exceeds 25 MiB. The largest file is the Linux ISO at 24555520 bytes.
The packed WASM is the rebuilt runtime
`b5472c12f26657e2d883bb44640d80e6ba16c2f153c02b0c042e46628e79310a`.
The preserved acceptance WASM remains
`e6978b434e795deb02baba98d16ad3cb223260737167791e32b32bbd4969501e`.
The preview at `http://127.0.0.1:8788/` serves COOP/COEP headers.

This package is not deployed to Cloudflare Pages. The compiled QEMU runtime reserves 2300 MB of WASM memory.

## Console and viewer

The Linux console shows the terminal, heartbeat, CPU owner, provider block counts, RAM fills and commits, storage reads, and controls for simulated provider disconnect and replacement.

A CPU transfer after RAM cache eviction stalled because interrupt completion cleared the vCPU exit request. The old provider stayed in the translation loop and the replacement never received the shared TCG context. Interrupt completion now leaves that exit request in place while a transfer is pending.

On the rebuilt runtime, `GENESIS_CONSOLE_HARDWARE_PASSED` covered RAM cache eviction, RAM loss and repair, storage loss and repair, and CPU replacement. Heartbeat advanced from 40 to 43. Provider 1 executed 15793 translation blocks.

Closing and reopening the viewer did not stop that guest.
`GENESIS_VIEWER_REOPEN_PASSED` recorded heartbeat 57, then 61 while the viewer was closed. Provider 1 continued from 83595 to 100714 translation blocks.

`node smoke/browser-test.cjs --linux-iso --socket-peers --distributed` also passed on the rebuilt runtime. Soak was 163708 ms. Provider 1 executed 7686 translation blocks. The guest did not reboot. Storage boot and repair passed. Peers in that run were simulated.

A static phone tab owns its own guest. Closing that tab stops that guest.

## Physical devices

`node genesis-qemu/devices/test-remote.mjs` stored RAM shards, a CPU checkpoint, and a storage object in separate processes reached at `172.30.0.2`.
RAM loss and repair still returned the committed page.
UDP discovery found the local announcer.
Enrollment ignored a client `physical: true` claim from this host.
`physicalNetworkPeers` was false.

No foreign provider answered discovery on this network. QEMU guest execution still uses simulated providers on one device. Remote CPU execution is refused until that device runs a QEMU provider.

`node genesis-qemu/devices/coordinator.mjs` starts a token-protected enrollment listener for agents on other machines. A loopback enrollment request is still rejected as physical proof. No second machine has enrolled.
No self-hosted worker is connected, so CPU, RAM and storage have not been proven across independent devices.
