# Genesis local instance service

This branch already contains the Pages ZIP and remote-hardware recovery work from the earlier development line. Native `/v1` management does not require OpenStack.

The service owns up to two volatile Linux instances. Start it from the genesis-qemu
directory with Node 22 after following the repository's QEMU build workflow
through preparation and native verification of the writable Linux fixture.
The same Playwright, Chromium, xterm and xterm-pty dependencies are required.

```sh
node cloud/service.cjs
```

Open the private loopback link printed by the process. Save the link privately
for reconnecting. The viewer removes its secret from the address bar. A page
reload without the original link will require reopening the link. The token
grants management of both lab instances. Do not expose either the
management service or the internal test fixture servers to a network.

Select **Start instance**. The service forks a separate browser QEMU owner.
It performs the existing acceptance sequence on every boot, including
intentional provider losses, writable disk repair, swap recovery and guest
memory checks. Allow several minutes. ACTIVE requires the verified Linux
guest and fresh serial heartbeats. The dashboard shows status and telemetry,
without a guest shell. Close the page and reopen the link to observe the same
instance. Stop and discard destroys the VM, including the lab disk. Ctrl+C
stops the service and both owners.

## Local API

Use the printed origin and send the link fragment as a bearer token.
The service keeps one record per slot. It accepts one fixed
profile and rejects extra fields. The native `/v1` API is the required
management interface. An optional [OpenStackClient adapter](../../genesis-openstack/README.md) can share
the primary instance slot at `/v2.1`, but Genesis does not need OpenStack to
boot, provision, network, or recover a guest.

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
There is no persistent scheduling, external network interface in the guest, owner
failover or multi-tenant isolation.

Run node cloud/test-service.cjs for lifecycle tests with a simulated owner.
Run node cloud/test-project.cjs and node cloud/test-native-without-adapter.cjs
to check project isolation and native management when the optional Compute
adapter is absent. Run node cloud/test-linux.cjs for the full browser and
guest test with the prepared fixture. Run node cloud/test-native-management.cjs
to boot a second real guest through `/v1` only. These start and discard their
own temporary instances. OpenStackClient is not required.

## Guest web service

After the workload check, Linux brings up its loopback interface and starts
a separate HTTP server process on 127.0.0.1 port 8080 inside the VM. Select
**Check guest web server** on the dashboard, or send an authenticated GET
to `/v1/instances/{id}/health` on the local management service.

The gateway sends a fresh random challenge through the pinned guest control
page. Guest PID 1 performs a TCP GET to its own web server. The browser
checks the HTTP framing, challenge, server PID, kernel and request counter
before the host returns the verified JSON. One request is allowed at a
time. The endpoint accepts no destination, arbitrary URL or headers to
forward. It returns 401 without a token, 429 when busy, 503 when inactive
and 502 on a failed guest response.

This test covers loopback TCP and the private Genesis application gateway.
QEMU still uses `-nic none`. There is no guest Ethernet adapter, external
IP routing, DNS, general web proxy or publicly reachable endpoint.

## Private guest IP route

**Test private WebRTC route** runs eight request and reply exchanges.
The authenticated API operation is POST /v1/instances/{id}/network-check.
An isolated Chromium peer sends fresh IPv4 UDP packets from 10.77.0.2
port 40000 over an ordered WebRTC channel. A fixed guest control buffer
feeds Linux TUN interface gen0 at 10.77.0.1. A UDP socket on port 8081
checks the payload and returns a counter with the challenge. Replies come
back through TUN and WebRTC. This path is separate from HTTP on loopback.

Each trusted sender paces 512-byte IP packets at 1,024 bytes per second,
with one packet of initial credit. Idle time adds no credit. The checks
reject unexpected addresses, ports, fragmentation, malformed checksums,
replayed replies and overlapping requests. This is a private point-to-point test
on a single machine. There is no public forwarding or guest Ethernet NIC.
The budget excludes transport overhead, retransmissions, RAM and disk
traffic. It does not limit total device bandwidth.

## Two-guest web test

From genesis-qemu with the verified writable image and QEMU build installed,
run `node cloud/test-pair.cjs`. The dashboard test starts two independent
browser owners with separate Linux guests, disk providers and swap pools.
Both must pass the existing recovery checks before pairing. A second TUN
interface, gen1, connects the client at 10.78.0.2 to TCP port 8082 on the
server at 10.78.0.1. Each guest runs its own TCP stack. Browser code checks
the route and IPv4 headers, then relays packets over a reliable WebRTC
channel with a 1,024 IP-byte/s pacing budget per sender and a 576-byte MTU.

Two GET requests use distinct challenges. The client checks the HTTP status,
content type, length and challenge. The test compares the HTML observed at
both ends, the server tag and counters, byte totals and guest heartbeats.
The harness exchanges SDP, test commands and observations. It never relays
the TCP packets. Both VMs are discarded when the test completes.

## Managing the pair

Once the first instance is ACTIVE, select **Start client VM**. Serial startup
avoids simultaneous swap pressure. Each slot reserves a fixed private address.
The service configures gen1 and negotiates WebRTC after both boots, even
with the viewer closed. Wait for CONNECTED and select **Fetch webpage from
server**. The client requests a fresh page and the dashboard displays the
verified response as text. Reopen the original link to see the latest result.

- GET /v1/fleet returns both slots, route state and the latest proof.
- POST /v1/fleet/client starts the fixed client profile once per pair.
- POST /v1/fleet/fetch requests a page from the fixed peer only.
- DELETE /v1/instances/{id} discards either guest. Its peer continues running.

All operations require the same bearer token. The original collection endpoint
and Compute adapter still target the primary. This is a fixed pair on one
host with no DNS or Internet gateway. After pairing, stop both guests before
building a new pair. CONNECTED reports successful setup and fresh guest
heartbeats. Fetch a page to verify current end-to-end connectivity.
