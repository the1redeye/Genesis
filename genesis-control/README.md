# Genesis fixed-member disk head quorum precursor

The writable disk fabric stores immutable SHA-256-addressed generations. A
returned receipt selects a generation, but the previous prototype had no
replicated authority for the latest receipt: a process that lost its copy of
the receipt could not safely recover the latest acknowledged version.

This isolated prototype uses five fixed, pinned Ed25519 metadata voters and
three-voter certificates. Each voter durably signs at most one proposal per
disk and generation, referencing the previous certified proposal (not a
particular encoding or signer subset of the previous certificate). Durable
atomic no-overwrite installation prevents two concurrent requests from both
winning the same vote. Three distinct signatures are required; any two
three-of-five vote sets intersect. Publication is acknowledged only after
three voters persist the certificate. A fresh reader requires three valid
voter replies and selects the highest authenticated generation observed.
Any acknowledged publication quorum intersects a later read quorum.

A client can also reconstruct an unpublished certificate from three matching
persisted signed votes. It never treats one vote, an uncertified provider's
claim, or the availability of a storage object as a latest-head decision.

## Test

```sh
node genesis-control/test-quorum.mjs
```

The test uses five independent durable metadata processes and five durable
storage provider processes. It creates actual disk generations using the
existing storage fabric, races two conflicting receipt proposals, restarts a
signer abruptly and verifies it cannot change its vote, reconstructs an
abandoned certificate, rejects tampered certificates, and publishes another
generation on just three voters. It then kills two metadata voters and two
storage replicas. A freshly launched recovery process receives only the disk
ID, pinned public keys, and endpoints — not the latest receipt or manifest
hash. It must discover the acknowledged generation through the surviving
quorum and read the exact 4096-byte guest-disk payload from the sole surviving
data replica. Finally it repairs the data replicas and commits another
generation through the three remaining voters.

## Explicit limits

* This is a fixed-roster, crash-fault precursor, not Raft/Paxos or Byzantine
  consensus. It assumes voter private keys and durable one-vote records are
  honest and protected. It does not solve split-vote liveness, leader
  election, terms, replicated membership or peer replacement. A split vote
  with no reachable majority fails closed and may permanently block that
  generation until a proper consensus/reconfiguration mechanism exists.
* A certificate authenticates the selected receipt, not the accessibility of
  the disk contents. Voters do not independently verify storage publication;
  an honest caller must obtain a verified disk receipt first. Availability
  of acknowledged disk contents still depends on the data replica policy.
* Publication interrupted before a quorum acknowledgement may have an
  uncertain outcome if a valid certificate was already persisted by some
  voters. An observed valid higher certificate is never silently rolled back.
* All test processes are on one physical host. The test does not prove
  distributed CPU/RAM, browser/device loss while a VM is running, or
  independent physical failure domains.
* The QEMU disk mailbox does not yet use this metadata protocol. Next
  integrate a safe head publication/recovery contract and then add genuine
  fault-tolerant membership and fencing. No workflow artifacts or key files
  are persisted; only test logs are retained.
