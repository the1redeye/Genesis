# Genesis writable disk fabric precursor

The existing QEMU integration serves a verified, **read-only ISO**. Full
browser QEMU CI run 49904999738 passed: Linux x86_64 kernel 6.12.11-tinycore64,
PID 1, 11,814 successful media requests, zero failures, 11,813 requests after
loss of two actual storage processes, replicas restored from one to three,
guest heartbeat 3 before repair, 21 at repair completion and 23 afterward.
This establishes a live Linux CD boot and storage repair on a single physical
runner, not distributed CPU/RAM. This isolated
precursor adds the next capability: a sparse writable virtual disk whose
acknowledged versions can be recovered from any surviving verified replica.

## Contract

* 4 KiB content-addressed blocks, sparse zero blocks and immutable manifests.
* A write supports arbitrary byte ranges, creates a new generation, stages the
  referenced blocks, and acknowledges a receipt only after all three distinct
  configured replica targets return all referenced objects with matching hashes.
* Each demo provider stores its own objects on disk using an atomic install,
  file and directory fsync, and verification. The client also verifies all
  retrieved bytes. A corrupted or unavailable provider cannot supply unchecked
  data to the disk reader.
* The explicit receipt (disk id, generation, manifest SHA-256) is the committed
  disk reference. Reads and repair never infer a mutable latest version from
  whichever provider happens to answer. A failed write does not change that
  receipt; incomplete staged immutable objects may remain orphaned.
* Repair copies the committed manifest and every referenced object from a
  surviving verified source to three targets, then checks the unchanged receipt.
  This is storage redundancy restoration, not movement or reboot of a VM.
* This prototype intentionally rejects new commits without three verified
  replicas. Reads may continue with one. It does not promise write availability
  during a two-replica outage.

The browser-compatible disk core uses Web Crypto and Uint8Array with an
injectable object-store transport. The example provider and test use actual
independent Node.js processes, loopback HTTP and separate local filesystem
directories. They are not WebRTC or production provider enrollment.

## Automated acceptance

Run with Node 22+:

```sh
node genesis-storage/test-durable-disk.mjs
bash genesis-storage/qemu/test-driver.sh
node genesis-storage/qemu/test-disk-mailbox.mjs
# Actual Chromium proof (optional locally; mandatory in CI):
(cd genesis-storage && npm install --no-save --package-lock=false playwright@1.52.0 && npx playwright install --with-deps chromium)
node genesis-storage/qemu/test-disk-mailbox.mjs --browser
```

The test creates five real provider processes, verifies unaligned writes on three
replicas of a 96 KiB sparse disk, kills two providers with SIGKILL, verifies the
entire last acknowledged generation from the lone survivor, rejects degraded
writes without changing that generation, and repairs onto two empty providers.
It verifies resumed writes, abruptly restarts all three repaired providers and
reads the exact committed bytes from each independently. Finally it tests
corruption and a fabricated provider response.

The independent GitHub Actions workflow does not cancel or rebuild the QEMU
ISO acceptance. It uploads no binaries or guest images.

## Writable worker bridge

The candidate `genesis-disk.c` driver implements read, write and flush using
the same direct browser Worker/shared-memory messaging technique as the
verified ISO path. The two protocols have separate session tokens and worker
commands. The owner serializes operations and repair against the explicit
current disk receipt. The write-through bridge publishes a new receipt only
after all replicas verify and the waiting module atomically accepts completion;
a late result after timeout cannot publish a rejected write. This does not
provide distributed multi-writer fencing: it is a local single-session
acknowledgement fence. A request larger than 64 KiB is chunked by the candidate
C driver; a later chunk failure may leave earlier acknowledged chunks committed.

The native mock C tests exercise callback geometry, vector copies, read-only
protection, timeouts and flush. The worker test executes an actual shared-memory
WASM module calling the source-extracted C EM_JS body, with real independent
HTTP providers and durable object writes. It tests reads, writes, flush,
timeout, process loss and repair in one persistent WASM worker. Node uses the
BroadcastChannel fallback; mandatory Chromium CI exercises direct Worker
messaging. A passing ABI probe is not a compiled QEMU or Linux guest disk
execution result.

## Limits and next integration

This is an explicit single-writer, immutable-receipt test protocol, not a
distributed consensus or fencing implementation. The caller must serialize
writes and retain the receipt; a durable replicated authority for the latest
receipt, authenticated provider identities, lease/fencing, garbage collection,
timeouts, parallel/batched flush, crash-recovery policy for interrupted
commits and placement across physical failure domains remain follow-on work.
Multiple writers with the same parent can make divergent receipts; neither
receipt is elected automatically. Process restart on one physical machine is
not a physical-device or power-loss test.

Run 49908186541 passed all 13 durable storage checks, 16 native mock-driver
checks, and the 10 writable WebAssembly mailbox checks in both Node and real
Chromium. The next full QEMU build registers the separate writable driver,
verifies its unique EM_JS import is linked, and adds a real Linux guest acceptance.
The build and full guest-level integration remain unverified until that CI run
passes. The existing
read-only CD path remains unchanged. The next integration should attach a
separate writable disk to the already validated Linux VM, write and fsync
guest-generated data, remove two replicas, verify reads, repair, and verify
fresh writes from that same VM. CPU/RAM distribution and viewer independence
are separate future milestones.

## Combined Linux guest test

The new optional instrumented Tiny Core CD appends a statically linked x86_64
PID-1 executable while preserving the pinned upstream kernel and original
initramfs. It checks an exact 1 MiB test disk, uses aligned O_DIRECT read/write,
and calls fsync. The native local-CD/raw-disk control must pass before that
same generated ISO is eligible for the combined browser test.

The browser QEMU test mounts the CD via the previously verified Genesis ISO
protocol and a separate writable raw Genesis disk through the new protocol.
The guest writes the first deterministic 4096-byte block and reads it directly.
The harness verifies that payload on all three durable providers, then kills
two actual durable-provider processes. It requires another complete 4096-byte
guest driver read and successive guest-emitted read sequence numbers while
degraded, verifies the unchanged receipt, repairs onto two originally empty
providers, and verifies all three copies. Only then does the host publish a
single reserved test-only gate block and the guest itself writes and flushes
a different previously zero block. The test requires exact guest data in all
three repaired copies and later uninterrupted heartbeats. No local writable
image or directly loaded kernel is allowed in the combined browser test.
A separate phase regression runs the actual acceptance state machine with
real providers, shared-memory mailbox, and synthetic guest markers; serial
markers alone cannot satisfy the post-loss read evidence. This is not
actual QEMU guest proof.

All providers run on one physical CI runner. The gate is a test-only mechanism,
not a production metadata or coordinator protocol.

### Native fixture device discovery

The independent native run 49909344565 booted the pinned writable fixture to
x86_64 PID 1 and enumerated the 1 MiB SCSI disk, but failed on mounting
`devtmpfs` with ENODEV. The custom init program had bypassed normal Tiny Core
device node creation. The revised fixture mounts sysfs, resolves the actual
registered sda device number, creates and validates a dedicated block device
node, and still enforces the 1 MiB geometry and O_DIRECT/fsync checks before
writing. The full QEMU workflow now gates its expensive compile on a passing
native writable fixture control. No successful actual QEMU writable guest
result has been recorded yet.
