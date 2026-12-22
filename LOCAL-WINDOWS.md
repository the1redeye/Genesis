# Genesis on your Windows desktop (`D:\Peoples\Genesis`)

Cloud Agent VMs are fine for CI-style checks, but full QEMU/Emscripten builds, Docker, and long browser soak tests belong on your machine. This repo is set up so **the entire tree and caches stay on D:**, not C:.

## Layout (all on D:)

| Path | Purpose |
| --- | --- |
| `D:\Peoples\Genesis` | Git repo (clone here) |
| `D:\Peoples\Genesis\.cache\tmp` | Temp files |
| `D:\Peoples\Genesis\.cache\npm-cache` | npm cache |
| `D:\Peoples\Genesis\.cache\playwright` | Chromium for tests |
| `D:\Peoples\Genesis\genesis-qemu\.build` | QEMU source + Docker build (large) |
| `D:\Peoples\Genesis\genesis-qemu\build-output` | Compiled WASM output |

## WSL vs Git Bash

On Windows 11, typing `bash` often runs **WSL** (`Windows Subsystem for Linux`). Genesis shell scripts need **Git Bash**, not WSL.

- Run: **`D:\Peoples\Genesis\.cursor\bash.cmd install.sh`** from the repo root, or  
- Full path: `"C:\Program Files\Git\bin\bash.exe" .cursor/install.sh`  
- **Preview without bash:** double-click **`Start-Preview.bat`** (plain `node`, no PowerShell).

Put **`C:\Program Files\Git\bin`** before `C:\Windows\System32` on PATH if you want `bash` to mean Git.

## Norton / IDP.Generic false positive

Norton may flag **`.cursor\start.ps1`** when it used a **hidden** `Start-Process` (behavioral “IDP.Generic”). That script only starts the local preview server; it is not malware.

**Preferred:** use **`Start-Preview.bat`** at the repo root — it runs `node .cursor\genesis-preview-server.mjs` in a normal console window. If you see **`EADDRINUSE`**, port 8788 is taken: run **`Stop-Genesis-Preview.bat`** or use the preview window you already left open.

**Or in PowerShell (foreground):**

```powershell
cd D:\Peoples\Genesis
node .cursor\genesis-preview-server.mjs
```

Use **http://127.0.0.1:8788/** (same tab). The home page green items are **links** into the Linux console, not instant actions.

After you click one:

- **Terminal + boot** need the QEMU WASM build (`genesis-qemu\build-output`). Until then the status box on the home page explains what is missing.
- On the console page, **hardware buttons stay disabled** until **Stage** is `running` (Linux boot can take several minutes). Open **Diagnostic JSON** if Stage stays `start` or `failed`.

To silence repeat alerts, add a Norton **exclusion** for folder `D:\Peoples\Genesis` (or only `D:\Peoples\Genesis\.cursor`) under *Settings → Antivirus → Scans and Risks → Exclusions*.

## Prerequisites

1. **Git for Windows** (includes **Git Bash** — required for `build-qemu.sh`)
2. **Node.js 22** (LTS) — add to PATH
3. **Git Bash** (comes with Git) — used by Genesis shell scripts
4. **Docker Desktop** — enable **WSL2** backend; needed for `genesis-qemu/build-qemu.sh`
5. Free space on **D:** — QEMU docker build and WASM artifacts are multi‑GB

Optional: set Docker Desktop **disk image location** to D: in Settings → Resources, so Docker’s own data does not fill C:.

## PowerShell and npm

If `npm -v` fails with *running scripts is disabled*, either allow scripts for your user:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

or use the `.cmd` shims (always works): `npm.cmd -v`, `npx.cmd -v`. The bootstrap script uses `.cmd` automatically.

## One-click setup (do everything)

1. Clone once to `D:\Peoples\Genesis` (see below if needed).
2. Optional: put browser zips next to the repo (avoids hung downloads):
   - `D:\Peoples\chromium-headless-shell-win64.zip`
   - `D:\Peoples\chromium-win64.zip`
3. **Double-click** `D:\Peoples\Genesis\Setup-Genesis.bat`  
   Or from Explorer: run as administrator only if `bash`/`tar` fail.

No execution-policy changes needed. Progress prints step by step; ends with `genesis-net` test when launched via the `.bat`.

## First-time setup (manual)

In **PowerShell**:

```powershell
Set-ExecutionPolicy -Scope Process Bypass -Force
cd D:\Peoples
git clone --branch genesis-v146-build --single-branch https://github.com/the1redeye/Genesis.git Genesis
cd Genesis
.\.cursor\windows-bootstrap.ps1
```

Or if the repo already exists at `D:\Peoples\Genesis`:

```powershell
cd D:\Peoples\Genesis
git checkout genesis-v146-build
git pull
.\.cursor\windows-bootstrap.ps1
```

## Every new terminal session

**Easiest (bypasses script policy):** double-click or run from cmd:

```bat
D:\Peoples\Genesis\.cursor\Genesis-Dev-Shell.bat
```

**PowerShell** (same window — run Bypass **before** dot-sourcing):

```powershell
cd D:\Peoples\Genesis
Set-ExecutionPolicy -Scope Process Bypass -Force
. .\.cursor\setup-genesis-env.ps1
```

**One-time (recommended):** allow your own scripts:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

Then `. .\.cursor\setup-genesis-env.ps1` works in every new window.

**Git Bash:**

```bash
cd /d/Peoples/Genesis
export GENESIS_ROOT='D:/Peoples/Genesis'
export GENESIS_WORK_ROOT='D:/Peoples/Genesis/.cache'
source .cursor/setup-genesis-env.sh
```

## PowerShell vs Git Bash paths

| Shell | Go to the repo |
| --- | --- |
| **PowerShell** | `cd D:\Peoples\Genesis` |
| **Git Bash** | `cd /d/Peoples/Genesis` |

`/d/Peoples/...` **does not work in PowerShell** (it looks for `C:\d\Peoples\...`).  
Shell scripts such as `build-qemu.sh` and `source setup-genesis-env.sh` run in **Git Bash**, not PowerShell.

**QEMU build (easiest):** double-click **`Build-QEMU.bat`** at the repo root (Docker Desktop must be running).

## Common commands (from repo root)

```powershell
cd D:\Peoples\Genesis
# If dot-sourcing .ps1 fails, first verify:  Test-Path .\Set-Genesis-Env.ps1
# If False:  git pull origin genesis-v146-build
Set-ExecutionPolicy -Scope Process Bypass -Force
. .\Set-Genesis-Env.ps1
# Or skip .ps1 entirely:
.\Genesis-Run.bat node genesis-net\test-ip.mjs
.\Genesis-Run.bat node genesis-control\test-quorum.mjs
.\Genesis-Run.bat node genesis-ram\test.mjs
```

**Dev shell with env loaded:** double-click **`Genesis-Dev-Shell.bat`** (repo root).

Preview UI (Git Bash):

```bash
source .cursor/setup-genesis-env.sh
bash -l .cursor/start.sh
# http://127.0.0.1:8788/
```

Full patched QEMU build (Docker Desktop running):

- **Windows:** double-click **`Build-QEMU.bat`**, or in Git Bash:

```bash
cd /d/Peoples/Genesis
source .cursor/setup-genesis-env.sh
cd genesis-qemu
./build-qemu.sh
```

See `genesis-qemu/README.md` for acceptance test sequences.

## Cloud Agent vs local

| | Cloud Agent (Linux) | Your desktop |
| --- | --- | --- |
| QEMU compile | Slow / resource limits | Docker Desktop, full CPU/RAM |
| Docker | Often `sudo` / no nested KVM | Native Docker Desktop |
| Disk | VM disk | **D:\Peoples\Genesis** |

Develop and run heavy tests locally; use Cloud Agents for git/PR automation if you want, with this repo path on D: as the source of truth.

## Overrides

Different root on D:? Set before sourcing setup:

```powershell
$env:GENESIS_ROOT = 'D:\Peoples\Genesis'
$env:GENESIS_WORK_ROOT = 'D:\Peoples\Genesis\.cache'
```