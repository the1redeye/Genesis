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
* The original one-vote protocol remains isolated. See the successor below. Next
  integrate a safe head publication/recovery contract and then add genuine
  fault-tolerant membership and fencing. No workflow artifacts or key files
  are persisted; only test logs are retained.

## Recoverable multi-ballot successor

The original one-vote prototype remains as a regression test. The new
`ballot.mjs` / `ballot-voter.mjs` pair implements a per-generation
two-phase Paxos-style protocol for the same immutable receipt format,
with a separate signature domain. Each acceptor persists its highest
promised ballot and its last accepted value atomically before responding.
An honest new proposer must collect three promises and adopt the
highest previously accepted value, even if it differs from its own
candidate. Every decision requires three distinct Ed25519 signatures
on the *same* ballot and proposal. Published decisions are durable on
three acceptors before acknowledgement.

```sh
node genesis-control/test-ballot.mjs
```

The acceptance test deliberately leaves two minority ballots (2, 2, 1),
restarts an acceptor without resetting its state, rejects an old ballot,
and resolves the split with a higher ballot. It also chooses a later
generation on three acceptors without publishing a certificate, kills
two of those acceptors and two storage replicas, and starts a new
client without the abandoned proposer's receipt, certificate or identity.
The one intersecting accepted record lets the fresh proposer safely
choose the same version in a new ballot. The client reads its exact
4096-byte payload from the sole surviving storage replica. Two available
metadata voters cannot choose; three can choose another generation
after replica repair.

This is a fixed-membership crash-fault test, not production Multi-Paxos
or Byzantine consensus. A stable honest proposer must eventually be able
to communicate with a majority; concurrent repeated contention can
exhaust bounded retries. Acceptor directories must not be shared by
multiple live processes or rolled back. Authentication is a lab bearer
token over loopback HTTP; membership changes, authenticated peer
enrollment, transport security, fencing of VM execution, independent
verification of data placement by voters, and automatic writer failover remain
unimplemented. An uncertain operation must be recovered, not assumed
to have failed. The `head` helper reads published certificates, and the
fresh recovery client additionally resolves the next accepted slot.
Neither protocol makes a VM's CPU or RAM distributed.

## QEMU writable integration

The writable Linux acceptance path uses five independent ballot voters.
It waits for majority publication of each disk version before acknowledging
the guest write, and checks the published disk version on flush. The test
terminates two voters and two data providers together. It verifies the
first version through the remaining majority, checks direct reads during
the outage, restores three data copies, and requires the surviving voters
to publish both the test gate and subsequent guest write.

The lab assumes one active VM writer. A write timeout during voting may
leave a chosen value. The mailbox then rejects further I/O until recovery.
Run node genesis-control/test-mailbox-recovery.mjs to force this race and
verify that reopening on the published version preserves the bytes.
Automatic VM restart and writer leases are outside this test.
