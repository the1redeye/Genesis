# Genesis writable disk fabric precursor

The existing QEMU integration serves a verified, **read-only ISO**. This isolated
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

QEMU does not yet issue reads or writes through this new protocol. The existing
read-only CD path remains unchanged. The next integration should attach a
separate writable disk to the already validated Linux VM, write and fsync
guest-generated data, remove two replicas, verify reads, repair, and verify
fresh writes from that same VM. CPU/RAM distribution and viewer independence
are separate future milestones.
