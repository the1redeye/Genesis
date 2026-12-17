# Browser-to-browser volatile RAM experiment

The harness opens an owner and seven isolated Chromium contexts on one
runner. Five contexts hold data and parity shards. Two start empty. The
trusted test harness passes SDP descriptions, session IDs and close commands.
Only the reliable ordered WebRTC data channels carry shard requests and
payloads. The provider validates SHA-256 on receipt, keeps up to 128
immutable shards in memory, and returns the bytes on request. The owner
verifies every read and checks the digest of reconstructed pages.

The standalone exercise writes 32 pages through a WebAssembly window,
closes two contexts, verifies the pages from three survivors, repairs
onto the spares, overwrites a page, and closes two more original contexts.
It repeats the scan using both replacements. With only two remaining
providers the final read must fail. The harness checks provider and owner
message counts against one another and rejects unexpected HTTP traffic.

Run from genesis-qemu after installing the workflow's Playwright and Chromium:
`NODE_PATH="$PWD/node_modules" node ../genesis-rtc/test.cjs`.

In the Linux write-loss workflow boot, the eight cooperative pinned pages
also use this transport. QEMU pauses access to those test pages through
the guest handshake. The read-loss boot retains the process-based
control for those eight pages.

Both Linux boots use a separate pool of nine WebRTC sessions for the
entire 192 MiB swap device. After the initial eight-page eviction and
repair, mutable slots carry the 272 MiB workload's swap traffic. Each
channel handles up to 16 shards per batch with a readback on writes.
The second pair of sessions closes before a selected read in one boot.
In the other boot, both sessions disappear after storing a write but
before replying. The browser preflight also interrupts an overwrite and
checks that the newest version survives repair.
The owner checks reconstructed page hashes and reads repaired slots
through both replacements. The harness compares per-session counters.
The standalone swap check uses synthetic guest markers and 4,096 slots.
Only the QEMU tests require actual Linux page faults and guest verification.

These are independent sessions within one Chromium instance on one host.
No STUN/TURN service, public signalling, persistent enrollment or physical
device discovery is configured. The tests depend on the original owner,
which retains the page table, and do not demonstrate host or CPU failover.
