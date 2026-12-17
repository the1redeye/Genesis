# Genesis local instance service

The service owns one volatile Linux instance. Start it from the genesis-qemu
directory with Node 22 after following the repository's QEMU build workflow
through preparation and native verification of the writable Linux fixture.
The same Playwright, Chromium, xterm and xterm-pty dependencies are required.

```sh
node cloud/service.cjs
```

Open the private loopback link printed by the process. Save the link privately
for reconnecting. The viewer removes its secret from the address bar. A page
reload without the original link will require reopening the link. The token
grants management of the entire lab instance. Do not expose either the
management service or the internal test fixture servers to a network.

Select **Start instance**. The service forks a separate browser QEMU owner.
It performs the existing acceptance sequence on every boot, including
intentional provider losses, writable disk repair, swap recovery and guest
memory checks. Allow several minutes. ACTIVE requires the verified Linux
guest and fresh serial heartbeats. The dashboard shows status and telemetry,
without a guest shell. Close the page and reopen the link to observe the same
instance. Stop and discard destroys the VM, including the lab disk. Ctrl+C
stops the service and its owner.

## Local API

Use the printed origin and send the link fragment as a bearer token.
The service keeps only the current instance record. It accepts one fixed
profile and rejects extra fields. The [OpenStackClient adapter](../../genesis-openstack/README.md) shares
this instance slot and exposes a limited Compute API at /v2.1.

| Request | Result |
| --- | --- |
| POST /v1/instances | 202 and a BUILD record, 409 if occupied, 422 for an unsupported profile |
| GET /v1/instances | Current record or null |
| GET /v1/instances/{id} | The matching record or 404 |
| DELETE /v1/instances/{id} | Stop the owner and return the STOPPED record |

```json
{"image":"genesis-linux-x86_64","vcpus":1,"memoryMiB":256}
```

STALE indicates no fresh heartbeat for 15 seconds. A lost owner or failed
guest check produces ERROR. The boot ID is assigned by the owner at readiness.
The guest serial validator independently checks one PID 1 boot marker and
an unbroken sequence from heartbeat 1. The hardware profile uses local CPU
and base RAM with a 192 MiB WebRTC swap device, on one physical host.
There is no persistent scheduling, network interface in the guest, owner
failover or multi-tenant isolation.

Run node cloud/test-service.cjs for lifecycle tests with a simulated owner.
Run node cloud/test-linux.cjs for the full browser and guest test with the
prepared fixture. This starts and discards its own temporary instance.
