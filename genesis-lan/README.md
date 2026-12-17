# Genesis LAN memory test

Use a trusted private network where the browsers can reach one another.
You need Node 22, an HTTPS certificate trusted on the participating devices,
and its private key on the machine running the server. Keep keys outside the
repository. Substitute the machine's real LAN hostname covered by the certificate.

```sh
node genesis-lan/server.mjs https://lab.example.test:8443 /path/key.pem /path/cert.pem 1
```

1. Open the printed owner link on the first machine. Open the provider
   link on another device, such as a phone. Use 2 instead of 1 for two
   separate provider links. Each link grants access to a single role.
2. Keep the pages visible and awake. Wait for the owner to request a
   disconnect. Tap **Disconnect provider** on each linked device.
3. Check the owner's result and use **Copy summary**. Stop the server with
   Ctrl+C. Restart for fresh links if you refresh or the run fails.

The in-memory HTTPS server serves a fixed list of files and exchanges
one offer and answer per linked provider. Pairing expires in 15 minutes.
Links are secrets and contain tokens in the URL fragment. Share them
privately. No STUN, TURN or Internet relay is configured. Network isolation,
local network permissions or a VPN can prevent a connection.

The owner generates 4,096 random 4 KiB pages and holds only the page hashes
in the capacity store. Five active providers store 3+2 shards. Two other
providers are initially empty. One or two active providers are linked via
the server. The other sessions run inside the owner page. After two local
sessions close, all 4,096 pages must pass digest verification using every
linked provider. Repair then requires a second reconstruction using both
spares and one survivor. Once the linked providers disconnect, the owner
reads the entire dataset again with only those three remaining providers.

This is a standalone WebRTC transport and repair test. It requires the
owner to stay online and uses injected failures. It cannot count physical
devices or prove Linux or CPU failover. CI runs separate Chromium processes
on one runner and accepts a temporary self-signed certificate only inside
the automated test.

## Seven linked providers

Set the final server argument to 7 to put all seven providers on linked
pages. Open each private link once on its assigned browser. The owner
asks for providers 3 and 4 to disconnect first. Keep all other providers
online until the owner confirms repair and asks for providers 1 and 2
to disconnect. Providers 5, 6 and 7 must remain available to the end.

The Linux CI test runs this mode on one disposable runner. It puts seven
unprivileged browser processes in separate network namespaces with only
a private bridge and no gateway. After pairing it stops the HTTPS
server, disables two bridge ports per round, and checks all seven browsers
are still running by reading their counters through Playwright. It also
compares the kernel interface byte counts to the minimum shard traffic.
The CI certificate and Chromium ICE settings are confined to the test.
The owner retains the page table. This test covers link loss between
operations on one host, without a Linux guest or physical device claim.

## Unannounced read failures

The additional CI run loads a read-only 16 MiB snapshot. The test
harness randomly selects two of the five active providers. It holds
their first read replies in the provider browsers, drops both network
links, then releases the replies. The owner has no failure schedule or
list of selected providers. It verifies the in-flight batch from three
responses and probes missing providers before replacing them. A timeout
indicates unreachability, not proof that the remote process exited.

The owner rebuilds all pages and checks each one using both spares
and a surviving shard. Only after that verification can the spares join
the active set. Two more original providers lose their links during the
next read. With no spares left the owner scans the snapshot using the
three remaining providers. A final local channel closure must cause
the next read to fail. The test compares owner decisions with the
independent link cuts and checks per-provider traffic.

Run node genesis-lan/test-recovery.mjs to exercise all ten initial pairs,
a transient miss, sequential single losses and corrupt repair data.
This mode serializes reads, blocks writes once reading begins and stops
on unverifiable data. It does not test live swap writes or owner loss.
