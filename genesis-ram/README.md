# Genesis volatile memory experiment

Run `node test.mjs` or install the Playwright version in the RAM workflow
and run `node test.mjs --browser`. Each run starts seven local processes.
Five hold shards in memory, with two empty spares. The peer code uses
the existing object transport with independent tokens and no disk backing.

A single client explicitly pages 32 random 4 KiB pages through a fixed
64 KiB WebAssembly memory. WASM instructions write and read sentinel
words. JavaScript handles page selection, eviction, reconstruction and
full-page SHA-256 checks. The client clears the window before failure
injection and retains a table of digests, versions and peer placement.
The test compares every restored page with its original digest.

Each page uses three 1,366-byte data shards and two parity shards over
GF(256), including two padding bytes. Any three valid shards reconstruct
the page. Writes require all five verified readbacks. Repair checks all
pages before switching placement. The test kills two providers, scans
all pages, verifies a failed write preserves the earlier version, repairs
onto both spares and overwrites one page. It kills two more original
providers and checks all pages again using both replacements. Losing a
third active provider must make reads fail. Separate codec tests cover
all ten pairs and corruption tests substitute incorrect bytes.

This single-host lab uses explicit asynchronous paging. QEMU's guest RAM
is still local. The pager needs its live owner and page table. Each peer
caps immutable objects at 128, with no garbage collection or automatic
membership. HTTP and test credentials are for loopback only. The proof
does not measure production latency, physical-device loss or CPU failover.

## Cooperative Linux page recovery in browser QEMU

The writable boot test adds a second experiment beyond the standalone
pager. The PC overlay announces the 256 MiB guest RAM span to the harness.
Linux PID 1 pins eight anonymous data pages and one control page. The
harness locates uniquely tagged pages within that span and waits for the
writable storage test to pass. It stores five shards per page, clears the
eight guest frames and waits for PID 1 to confirm every word is zero.
Two actual RAM processes are killed before reconstruction. The guest
checks each restored page against its own digest, writes a second set
of values, and repeats after repair onto two spares. The second loss
forces reads through both replacements. Acceptance requires two more
continuous guest heartbeats after the second verification.

Run node genesis-ram/test-live.mjs for the simulated control protocol.
Only the full browser workflow exercises Linux. This is a trusted,
cooperative test with a fixed working set. Clearing a frame retains
its WASM allocation. There is no interception of arbitrary guest loads,
transparent page fault handling, capacity expansion or host failover.

## Linux anonymous memory and swap

The writable fixture also has a separate 192 MiB blank virtual device on
IDE index 1. Native QEMU uses a disposable raw device for the control.
Browser QEMU serves this device from a separate group of volatile RAM
peers using the existing block transport. Linux creates the swap header
and assigns slots. The lab requests eviction of eight anonymous pages
with MADV_PAGEOUT and requires mincore to report all eight nonresident.
The workload reads ordinary pointers and checks all eight digests. Linux
must record a major fault. Read-ahead can satisfy multiple pages per fault.

Before serving the first read of a written swap data slot, the backend
kills two of five providers. The browser requires full byte coverage of
eight slots after loss and repairs the header and all data onto two spares.
Run node genesis-ram/test-swap.mjs for the transport regression with
synthetic serial markers. Full acceptance requires actual Linux output.

This provides application-transparent page-in through a configured guest
swap device. The test explicitly induces eviction. QEMU still allocates
its base RAM locally, and the volatile page table needs its original owner.
This small test backend has no slot reclamation or long-running capacity
guarantee. A failed or ambiguous write fences the device.

## Working set above the assigned RAM limit

After the eight-page loss experiment the backend repairs the swap device
before returning the last restored page. The guest then allocates 272 MiB
of anonymous pages with 256 MiB of assigned RAM and a 192 MiB swap device.
The native fixture uses a disposable local device as a control. The browser
fixture uses five independent volatile peers. It writes every 64-bit word
from a per-page sequence seeded at runtime and keeps the allocation live
through the peak measurement. It verifies every word, releasing each
1 MiB chunk only after checking it. Linux chooses which pages to reclaim
under pressure. Acceptance requires a swap usage increase of at least
16 MiB, a major page fault during verification and at least 4,096 distinct
capacity slots written and read through the browser transport.

For this second phase each peer holds one mutable shard per occupied
swap slot. The single writer batches up to 16 pages per request, checks
all five shard readbacks, and keeps SHA-256 digests for reconstruction.
An ambiguous write fences the device. The capacity phase injects a second pair of
swap provider failures after the initial repair. It measures virtual
memory capacity on one physical host. It does not expand the emulator's base
RAM, distribute CPU execution or provide durable swap across restarts.

## Active paging failure and repair

The Linux swap harness starts nine WebRTC sessions, five active and four spares
for the two loss events. At the first capacity read after 4,096 distinct
slots are populated, the test closes two active browser contexts and checks
that their channels no longer respond before serving the request. The first 128 distinct degraded
slots must be read from the three surviving shards. Repair runs in bounded
batches during subsequent reads, with a serialized final sweep once the
guest has verified and released the allocation. A fresh three-shard
reconstruction requires both new providers and one original survivor for
each repaired slot. Guest traffic counters exclude maintenance reads.
A write covering a pending slot publishes all five new shards and removes
that slot from the repair queue. The old contents cannot replace the write.

Run node genesis-ram/test-pressure-loss.mjs for a smaller real-process
test with a concurrent workload rewrite between reads and another process
loss after repair. The browser test uses predetermined membership and
fault injection. There is no general failure detector or multi-host test.

In the Linux boot with `--loss-on-write`, two WebRTC providers store a
batch after at least 12,288 occupied slots. The harness closes both
contexts before they can return the bytes. The writer learns the missing
positions from the failed requests. It checks the remaining three
readbacks, confirms both sessions are unreachable, and sends the original
shards to independent spares. It verifies a separate read through both
spares and one survivor against the proposed page hashes before publishing
the update. Old versions of overwritten slots are omitted from repair.

This is a single-owner, serialized, volatile swap device. An unverified
write fences the device. The test covers one loss event during the
capacity phase. It does not recover the owner, resolve simultaneous writers
or survive restart. Node tests cover every single and double loss position,
corrupt replacement data, a missing spare and insufficient acknowledgements.
