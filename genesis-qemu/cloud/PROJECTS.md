# Local projects

One controller manages one local project. The host issues distinct owner and reader tokens. GET /v1/project returns the active identity, role, instance limit and usage. Use the returned service.headers or service.readerHeaders for native requests. The compute adapter uses X-Auth-Token. Never log either credential. The instance limit defaults to two for the existing two-slot lab. Actual pool capacity and fleet constraints still apply.

Run node genesis-qemu/cloud/test-project.cjs and node genesis-qemu/cloud/test-service.cjs from the repository root. These use simulated workers. They do not prove Linux failover or Keystone integration.

Next step: persist standalone project and user IDs across restarts, rotate session credentials and keep peer contribution separate from tenant authorization. Keep the single-device path. Test simulated contributor loss below the cloud layer. Joining the collective must never publish local VM changes automatically.
