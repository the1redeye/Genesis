# Genesis recovery snapshot: Linux soak on provider RAM

This branch preserves the source and measurements from the local distributed run that completed before guest TCG was moved onto CPU provider threads.

Measured local result, 2026-12-19 09:20 UTC:

- Linux 6.12.11-tinycore64 booted
- soakMs 158512
- provider fills after cache drop: 37563
- heartbeats after cache drop: 128 to 136
- RAM replicas restored from 3 to 5
- CPU lease owner transferred from cpu-peer-0 to cpu-peer-1

The compiled WASM SHA-256 is f6408e0f82e1b05735c0af72e0698e3f81607e347d9572e02ae27d693a659f1e.
That runtime executed translation blocks on the QEMU vCPU thread under a Genesis CPU lease. It is not evidence that a replacement CPU provider executed guest instructions.

The WASM itself is retained outside this branch at the recovery artifact directory because it is a build product.
