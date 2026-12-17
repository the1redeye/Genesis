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
