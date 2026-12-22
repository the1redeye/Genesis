# Genesis local development on Windows with WSL2

This guide sets up a Windows desktop to build, test, and host Genesis from Ubuntu on WSL2. It does not change Genesis runtime code.

The QEMU WASM build needs Docker, about 16 GB of RAM, and several gigabytes of free disk. The browser runtime reserves 2300 MB of WASM memory. An iPhone may be unable to allocate that reservation even when the desktop host succeeds.

## 1. Windows prerequisites

Use Windows 11 or a Windows 10 build that supports WSL2. In an elevated PowerShell window:

```powershell
wsl --install -d Ubuntu-24.04
```

Restart if Windows asks. Then open Ubuntu and create the Linux user.

Optional, for iPhone access on the local network, create `%UserProfile%\.wslconfig`:

```ini
[wsl2]
memory=12GB
processors=4
networkingMode=mirrored
```

Then run `wsl --shutdown` and reopen Ubuntu. Mirrored networking lets a phone reach a server listening in Ubuntu. Without it, use the port-proxy commands in the hosting section.

Install Docker Desktop and enable its WSL2 engine for the Ubuntu distribution. Inside Ubuntu, `docker info` must succeed without `sudo` after the user is added to the `docker` group and the shell is reopened.

## 2. Automated Ubuntu installation

From the repository root in Ubuntu:

```bash
bash docs/local-wsl/install-ubuntu.sh
```

The script installs Git, Python 3, OpenSSL, Node 22, Docker, QEMU system tools, ISO tools, Playwright Chromium, and the Genesis browser packages. It does not compile QEMU. If Docker Desktop is already reachable, the script leaves that engine in place.

If the repository is still on the Windows filesystem, clone or copy it into the Linux filesystem first, for example `~/Genesis`. Builds under `/mnt/c` are much slower and can break file watching and executable bits.

## 3. Build cache and compilation

```bash
bash docs/local-wsl/genesis-local.sh build
```

The command reuses `genesis-qemu/build-output/qemu-web` when `SHA256SUMS` verifies. Otherwise it runs `genesis-qemu/build-qemu.sh`.

That build keeps these caches:

- `genesis-qemu/.build/qemu-0ef7b4e2814b231705d8371dd7997f5b72e70baf` for the pinned QEMU source
- the Docker image `genesis-qemu-build:8.2.0-0ef7b4e` for the pinned Emscripten toolchain
- `genesis-qemu/build-output/qemu-web` for the compiled WASM, worker, and firmware

Force a rebuild only when QEMU source or build configuration changes:

```bash
GENESIS_FORCE_BUILD=1 bash docs/local-wsl/genesis-local.sh build
```

## 4. Fixtures and browser dependencies

```bash
bash docs/local-wsl/genesis-local.sh fixtures
```

This builds the BIOS test ISO, prepares the Linux CD and the writable Linux fixture, then verifies both Linux images with native QEMU. Native verification does not replace the browser WASM tests.

## 5. Isolated regression tests

These commands reuse the compiled WASM and do not start GitHub Actions.

```bash
bash docs/local-wsl/genesis-local.sh pair 1
bash docs/local-wsl/genesis-local.sh native 1
```

`pair` runs `node cloud/test-pair.cjs` and requires `GENESIS_VM_TO_VM_HTTP_PASSED`. Logs are written under `genesis-qemu/build-output/pair-regression-*.log`. The hosted gate is 10 consecutive passes. A local run can use a smaller count while debugging, but that does not satisfy the hosted gate. The pair launch pins the client only when the host reports at least 4 logical CPUs.

`native` runs `node cloud/test-native-management.cjs` and requires `GENESIS_NATIVE_MANAGEMENT_PASSED`. Logs are written under `genesis-qemu/build-output/native-regression-*.log`.

Unit checks, including the checks that need a compiled runtime:

```bash
bash docs/local-wsl/genesis-local.sh unit
bash docs/local-wsl/genesis-local.sh browser-preflight
```

## 6. Full acceptance tests

```bash
bash docs/local-wsl/genesis-local.sh acceptance
```

This runs the same local sequence as the acceptance workflow after the browser dependencies and fixtures exist:

1. bridge, mailbox, storage, RAM, network, and provider checks
2. Chromium quorum, WebRTC paging, discovery, and browser RAM failover
3. local ISO control, Genesis ISO boot, socket boot, and Linux CD control
4. standalone hot-add, PID 1 repair, and distributed CPU/RAM recovery
5. VM-to-VM HTTP, writable swap recovery, provisioning, and native management
6. Pages pack and ZIP

The existing boot deadlines and heartbeat requirements are unchanged. The writable pair and native tests still wait up to 42 minutes for a guest that does not finish.

The hosted gate remains three consecutive full acceptance passes on one commit. A local pass does not replace that gate. Do not raise the existing boot deadlines or heartbeat requirements.

## 7. Local web hosting for iPhone testing

Pack the browser deployment, then start the page server in one Ubuntu terminal:

```bash
bash docs/local-wsl/genesis-local.sh pack
bash docs/local-wsl/genesis-local.sh serve
```

The page server listens on port 8788 and sends the COOP and COEP headers Safari needs for `SharedArrayBuffer`. On the desktop, open:

```text
http://127.0.0.1:8788/smoke/index.html?guest=linux&providers=standalone
```

An iPhone cannot treat the desktop LAN address as `localhost`. Safari also requires a secure context before the page is cross-origin isolated. Plain `http://<desktop-lan-ip>:8788/` is not enough for the WASM runtime.

For iPhone testing, leave the page server running and start the local HTTPS front in a second Ubuntu terminal:

```bash
bash docs/local-wsl/genesis-local.sh serve-https
```

That command creates a 30-day certificate under `~/.genesis-local/certs`, listens on port 8443, and forwards requests to the page server so the COOP and COEP headers stay in place. The certificate is local only. On the iPhone, install `~/.genesis-local/certs/cert.pem`, trust it in Settings, then open the printed `https://<desktop-lan-ip>:8443/smoke/index.html?guest=linux&providers=standalone` URL.

If WSL mirrored networking is off, forward both Windows ports after the servers are listening:

```powershell
netsh interface portproxy add v4tov4 listenport=8788 listenaddress=0.0.0.0 connectport=8788 connectaddress=127.0.0.1
netsh interface portproxy add v4tov4 listenport=8443 listenaddress=0.0.0.0 connectport=8443 connectaddress=127.0.0.1
```

Allow those ports through Windows Firewall for the local subnet only. Do not expose the management token or the packed server to the public internet.

A temporary HTTPS tunnel such as `cloudflared tunnel --url http://127.0.0.1:8788` can also provide a secure context. It is optional and is not a stable URL.

Keep the phone page open while the guest runs. Closing that tab stops a guest that the tab itself owns. The QEMU runtime still reserves 2300 MB of WASM memory.

## 8. Command summary

| Command | Purpose |
| --- | --- |
| `bash docs/local-wsl/install-ubuntu.sh` | Install Ubuntu build and browser dependencies |
| `bash docs/local-wsl/genesis-local.sh build` | Compile or reuse the QEMU WASM runtime |
| `bash docs/local-wsl/genesis-local.sh fixtures` | Prepare and natively verify Linux images |
| `bash docs/local-wsl/genesis-local.sh unit` | Run unit and provider checks |
| `bash docs/local-wsl/genesis-local.sh browser-preflight` | Run Chromium quorum, WebRTC, discovery, and browser RAM checks |
| `bash docs/local-wsl/genesis-local.sh pair 1` | Run the isolated VM-to-VM test |
| `bash docs/local-wsl/genesis-local.sh native 1` | Run isolated native management |
| `bash docs/local-wsl/genesis-local.sh acceptance` | Run the full local acceptance sequence |
| `bash docs/local-wsl/genesis-local.sh pack` | Pack the Pages directory and ZIP |
| `bash docs/local-wsl/genesis-local.sh serve` | Host the packed site on port 8788 |
| `bash docs/local-wsl/genesis-local.sh serve-https` | Host the packed site over local HTTPS on port 8443 |

Current diagnostic findings are in `docs/local-wsl/FINDINGS.md`.
