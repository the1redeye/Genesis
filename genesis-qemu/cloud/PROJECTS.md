# Local projects

One runtime manages one local project. The host issues distinct owner and reader tokens. GET /v1/project returns the active identity, role, instance limit and usage. Use the returned service.headers or service.readerHeaders for native requests. The optional compute adapter uses X-Auth-Token and is not required to manage a project. Never log either credential. The instance limit defaults to two for the existing two-slot lab. Actual pool capacity and fleet constraints still apply.

Run node genesis-qemu/cloud/test-project.cjs and node genesis-qemu/cloud/test-service.cjs from the repository root. These use simulated workers. They do not prove Linux failover or Keystone integration.

## Session continuity

Use runtime(manager, {identityFile, maxInstances}) and await host.attach() to issue a fresh loopback console. Each console has its own tokens. Await consoleSession.detach() to dispose that endpoint only. Await host.close() for explicit workload shutdown. The original listen() helper still exposes close() for full shutdown.

Set GENESIS_IDENTITY_FILE to a private local file path for CLI identity persistence. Use a private directory and one runtime per file. The record holds three IDs only. Neither VM state nor tokens survive runtime shutdown. Missing configuration selects ephemeral IDs.

Run node genesis-qemu/cloud/test-runtime.cjs. This removes a simulated capacity contribution while a separate local process sends fixture heartbeats without any console. It verifies reconnection, token rotation, project identity and quota. The pool reassigns reservations only. Execution stays on one host.

Next step is protecting the runtime and live guest state against worker loss. Keep tests on one machine first. Joining the collective must never publish local changes automatically.
