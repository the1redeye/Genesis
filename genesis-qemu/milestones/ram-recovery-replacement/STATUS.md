# RAM recovery and replacement CPU execution

The soak milestone WASM remains in `../linux-pid1-soak/` with SHA-256
`031e6d926fb653bbd82fb2aa6bd941d6f4d5219e79918c1032cc656c247e624c`.

## Preserved logs

- `distributed-120s-ram-recovery-replacement.log`: 120-second soak, RAM cache drop,
  RAM provider loss and repair, then replacement provider execution. The guest kept
  running on provider 1. The acceptance wait did not finish because the page grant
  counter stopped increasing.
- `short-ram-recovery.log`: later short run that completed RAM verify, TLB flush,
  cache drop, refill, and RAM replica repair. Heartbeats continued through sequence 42.
- `ram-verify-abort.log`: earlier cache-drop abort.
  `Genesis RAM verify failed for page 8199` at offset 2496, EIP `0x810e2a3b`,
  halted 0, fills 25354, commits 25354. The browser runtime reported
  `Aborted()` and, in the assertions build, `Aborted(native code called abort())`.
  No separate C stack trace was emitted.

## Short handoff run

`short-handoff-passed.log` and `short-handoff-passed.json` are from the binary
built before the experimental dirty-page change. The guest path reached
`stage=passed` without a reboot: RAM cache drop and replica repair completed,
then provider 1 executed 11506 translation blocks while provider 0 stayed at
1342507. CPU grants rose from 1312 to 1324. The browser assertion still required
a 120-second soak, and this run used a shorter soak, so the process exited 1.

## Outstanding issues

- The full 120-second acceptance run has not yet passed on the handoff fix.
- Dirty-page tracking is experimental until a rebuilt cache drop shows that guest
  stores after writeback are written back and verify succeeds.
- Combined CPU, RAM, and storage failover without a guest reboot still needs the
  full acceptance run.
- Peers in this test are simulated. They are not physical distribution.
