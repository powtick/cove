# Cove deployment

## Installing the hub

The target computer only needs Bash, curl, jq, OpenSSL and Docker Compose v2. For a direct install, use the existing PostgreSQL 18 and the same-version `pg_dump` and `pg_restore` instead of Docker. Public release packages and images are downloaded anonymously by default; there is no need to clone the source, install Bun or configure a token.

Download `install-hub.sh` from the repository's latest GitHub Release into an empty directory. Pick either command line, replacing `OWNER/REPO` with the owner and repository name after `github.com/` in the browser address bar.

```sh
curl -qfsSL --proto '=https' https://github.com/OWNER/REPO/releases/latest/download/install-hub.sh -o install-hub.sh
gh release download -R OWNER/REPO --pattern install-hub.sh
```

Choose either of the two installations below. Before a direct install, set `COVE_DATABASE_URL` from a secret manager first. Both support `--dir absolute-path`, `--port port` and `--bind IPv4`, and listen on all interfaces on port 47600 by default.

```sh
bash install-hub.sh --domain studio
bash install-hub.sh --direct --domain studio
```

- The Docker default directory is `~/.cove/hub-docker`. The script pulls `ghcr.io/<owner>/cove-hub:<version>` according to the release source's repository owner and the manifest version. When the pull fails, it downloads the same-version Linux binary, its signature, `THIRD_PARTY_NOTICES.md` and the [image definition](docker/Dockerfile.hub) into `runtime/`, verifies them and builds the image on the target computer. Both the release and development images include `/app/THIRD_PARTY_NOTICES.md`. The directory holds `compose.yaml`, `.env`, `setup.txt` and, for on-site builds, `runtime/`. New installations use project-scoped named volumes `data` at `/data` and `postgres` at `/var/lib/postgresql`. Enter the directory and run `docker compose exec hub cove hub status`.
- The direct-install default directory is `~/.cove/hub`. On a Mac logged in to the desktop it registers the `com.cove.hub.<directory digest>` LaunchAgent; on Linux it registers the `cove-hub-<directory digest>.service` user service and enables linger. It verifies the third-party notices against the release manifest and keeps them as `runtime/THIRD_PARTY_NOTICES.md`. Check with `~/.cove/hub/runtime/cove hub status`, adding `--data path` for a non-default directory.
- Immediately save the recovery key in `setup.txt`, install the node on the host with the command in the file, enter the join code, then get the pairing link with the `cove hub pair` command the script suggests. A Docker host's node must connect before there is an address usable from a phone. The join code is valid for 10 minutes; when it expires, run `cove hub setup` again on the hub for a new one. Never share the whole file.
- Re-running in the same directory keeps the configuration, the launched version and the domain. When the launched image is missing, it repulls or rebuilds at the original version. Later versions are checked automatically by the hub, and "Update all" is chosen on the devices page.

### Docker storage

The hub image inherits a volume declaration from the PostgreSQL base image. Compose mounts a temporary filesystem at `/var/lib/postgresql` on the hub service to avoid an unused anonymous volume. The database service keeps its own named volume at that path.

Keep the Compose project name and private `.env` file. Check actual volume names with `docker inspect --format '{{json .Mounts}}' $(docker compose ps -q)`. Recreating containers reuses their volumes. Avoid `docker compose down -v`, which deletes the project's volumes. Back up both the hub state and the database separately from the deployment files.

Re-running the installer leaves an existing Compose file and its mounts intact. To move an older directory-based installation, follow [Moving the hub](../docs/architecture/deployment.md#deploying-and-moving-the-hub). Changing a mount alone can start an empty database or create a new identity. Restore the original Compose file and password if either is missing.

### Optional private release source

When the repository is not yet public or a private fork is used, create a fine-grained token for that repository with only Contents read permission. First fetch the script with an authorized `gh release download`, and add `--token` at install time; it reads one line from standard input with echo off. A secret manager may also inject `COVE_GITHUB_TOKEN`, in which case no switch is needed. Do not put the token in command-line arguments. The token is sent only on the first request to the release API; redirects and image pulls do not carry it.

```sh
bash install-hub.sh --domain studio --token
```

With a fork, set `COVE_RELEASE_REPOSITORY=owner/repository-name` before the first install. A custom API uses `COVE_RELEASE_API`, and when the container must reach it at a different address, also set `COVE_HUB_RELEASE_API`. The default repository comes from [`RELEASE_REPOSITORY`](../backend/src/shared/constants.ts), written into the install script at packaging time. To change the release source of an installed hub, see [Hub configuration](../docs/architecture/deployment.md#hub-configuration).

To change only the token, in the deployment directory run `docker compose exec hub cove hub release-token`, or for a direct install `./runtime/cove hub release-token --data "$PWD"`. The command reads the token from standard input, saves it encrypted, then checks immediately, waiting at most 10 minutes. A failed check exits with code 5 and reports `release_check_failed`. Add `--json` to read `data.reason` (`unauthorized`, `not_found` or `network`; timeouts count as `network`). The token is kept, and the hub checks again automatically. Use `cove hub status --json` to see `release`.

## Troubleshooting a node download

The first download for a platform can take a few minutes while the hub fetches and verifies the release. The installer prints each hub address, attempt and failure reason. If connecting takes five seconds, it moves on immediately. It retries empty replies, stalled transfers and other transient errors up to twice at the same address. A retry while waiting for the hub's first response can take up to five minutes before data starts flowing. Signature downloads try the last working address first.

If all addresses fail, check that the device can reach the hub over its LAN or VPN. Check the addresses in `cove hub status` and [set `COVE_HUB_ADDRS`](../docs/architecture/deployment.md#hub-configuration) if necessary. Automatic discovery skips common container and VM interfaces. For HTTP 503, check `release.check_error` in `cove hub status --json` and the hub's access to the release source. The hub can reuse a failed check for up to a minute.

After a download or signature failure, run the install command again with the same join code if it is still within its ten-minute lifetime. The code is not consumed until the join succeeds on the hub. For an expired code, run `cove hub setup` for the host node or use Add Node in the app for another computer.

## Node system service

This directory holds the system user service templates and install/uninstall scripts for `cove node` on macOS and Linux; Windows uses a per-user logon task managed by the binary itself. Agents' terminals are held by herdr-core (`hc`) on the computer, outside the node service's process group, so stopping, starting or upgrading `cove node` does not affect running sessions (see [terminals.md](../docs/architecture/terminals.md)).

The binary bundles these scripts. `cove node service install [--node-dir <directory>] [--no-start]` installs and enables the service, and `--no-start` only installs the files. `cove node service uninstall [--node-dir <directory>]` unregisters the service and cleans up managed hooks and skills, keeping local data. Both commands prefer `--node-dir`, then read `COVE_NODE_DIR`, and default to `~/.cove/node`.

## macOS (launchd)

- Template: [macos/com.cove.node.plist.template](macos/com.cove.node.plist.template)
  - Key settings: `KeepAlive.PathState` starts and stops with the node identity file, disabling the job by the actual main process id at removal, and re-enabling on reinstall; `ProcessType = Interactive`.
- The [hc template](macos/com.cove.hc.plist.template) generates `~/Library/LaunchAgents/com.cove.hc.plist`. launchd starts it at login in the maintainer's `gui/<uid>` domain and restarts it after an abnormal exit. When not logged in, it waits for the next desktop login. Upgrades do not force an hc restart, and uninstall touches only files with Cove marks and the corresponding jobs.
- Install and start:
  ```sh
  ./deploy/macos/install.sh --bin ~/.cove/bin/cove
  ```
- Uninstall (keeps `~/.cove/node` data by default; only an explicit `--purge` cleans it):
  ```sh
  ./deploy/macos/uninstall.sh
  ```

## Linux (systemd user service)

- Template: [linux/cove-node.service.template](linux/cove-node.service.template)
  - Key settings: `Restart=on-failure`, and `ConditionPathExists` checks the node identity file; the install script also calls `loginctl enable-linger "$USER"`, ensuring the node stays resident without a login session.
- Install and start:
  ```sh
  ./deploy/linux/install.sh --bin ~/.cove/bin/cove
  ```
- Uninstall (keeps data by default; only an explicit `--purge` cleans it):
  ```sh
  ./deploy/linux/uninstall.sh
  ```

## Windows (logon task)

On a Windows x64 PC, open Add Node on desktop or iPhone and select Windows. Paste the command in a regular PowerShell 5.1 or newer window. Enter the one-time join code when asked, or set `COVE_JOIN_TOKEN` for unattended use.

```powershell
curl.exe -q -fsS -k --pinnedpubkey 'sha256//<fingerprint>' 'https://<hub>/install.ps1' | Out-String | iex
```

The script checks or installs herdr-core, verifies the signed release using OpenSSH Client (install it in Windows Optional Features if missing), installs under `%USERPROFILE%\.cove\bin`, joins the node and registers the task. Run `hc update` in a non-elevated desktop session when prompted. Windows on Arm is unsupported. Smart App Control may block the executable because it lacks an Authenticode signature. To move from a source build, run the installer once with a fresh code. If the task was registered as administrator and Windows denies access after joining, run `& "$env:USERPROFILE\.cove\bin\cove.exe" node service install` once in an elevated PowerShell window under the same account.

- `cove node service install [--node-dir <dir>] [--no-start]` writes `<node dir>\service.ps1` and registers a per-user Task Scheduler task named `Cove Node <hash>` that runs it hidden at logon with `HOME`, `CODEX_HOME` and `COVE_NODE_DIR` set; the script runs the node through `cmd.exe`, appends stdout and stderr byte for byte to `<node dir>\logs\node.log`, restarts it two seconds after any non-zero exit and exits 0 when the node exits 0. It needs no administrator rights. Reinstall restarts only the running node identified by its PID, command and directory. `--no-start` only registers the task.
- `cove node service uninstall [--node-dir <dir>]` ends and deletes the task, stops the matching node if still running, removes `service.ps1` and aligns the managed hooks and skills, keeping the node directory.
- `cove node service install` expects `hc` to be installed already (`%LOCALAPPDATA%\Programs\herdr-core\hc.exe` or on `PATH`); when the first connection fails the node runs `hc server start`. No hc service check runs on Windows; if hc was started elevated and the node cannot open its pipe, the log and `cove doctor` report `terminal_host_access_denied`.
- Local CLI and hooks use a named pipe named from the node directory; `.cove\hook.json` names a non-default node directory for hooks without `COVE_NODE_DIR`. “Update all” renames the current binary to `cove-<old version>.exe` and moves the verified update into place as `cove.exe`. Running agent wrappers keep their version until they exit. The node tries to remove unused versions at startup, after updates and whenever a session ends.
- **Recovering after power loss.** If the PC loses power or the updater is killed between the two renames, `cove.exe` can be missing and the task keeps failing to launch. In `%USERPROFILE%\.cove\bin`, rename the previous `cove-<old version>.exe` back to `cove.exe`. For an update, use the exact file named by `prev_bin_path` in `<node dir>\update-pending.json` (it may have a suffix such as `_1`). Keep the pending record. The service loop restarts the node and the hub reports the failed update on reconnect. Choose Retry.

## Terminal manager (hc)

Both install scripts and the `install.sh` generated by the hub check hc first (see [deployment.md](../docs/architecture/deployment.md#install-upgrade-and-uninstall)):

- Not installed: install it with hc's official install script (`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`).
- On macOS, when hc is not found at first install, the node can still be installed. When a managed node re-registers the LaunchAgent after a binary upgrade and hc is not in the service's PATH, it logs an `hc_service_registration_failed` warning and keeps starting. After installing hc, run `cove node service install`.
- Installed but below the minimum version Cove requires (`MIN_HC_VERSION` in `backend/src/shared/constants.ts`): state which version is needed and ask whether to `hc update`; do not start sessions without upgrading.
- Each time the node connects to hc it also verifies the protocol generation and version, reporting `terminal_host_incompatible` when not new enough.

## Docker hub

Build a local image that can import signed packages from source at the repository root for development only. For real deployment use the [install script](#installing-the-hub).

```sh
docker build -f deploy/docker/Dockerfile -t cove-hub:local \
  --build-arg COVE_BUILD_VERSION=0.1.1 \
  --build-arg COVE_RELEASE_SPKI="$(bun run backend:dist --public-key)" .
```

The port is published as `47600:47600` by default, with no need to fill in an interface address. Create the domain with `docker compose exec hub cove hub setup --domain <domain-name>` and save the recovery key. Use the install command and join code given by the domain-creation command only on this host. After the host node connects, `docker compose exec hub cove hub status` lists the currently available addresses. Run `cove hub pair` inside the container to get a code for the phone to scan. To keep a specified preferred address and automatically add LAN and mesh network addresses, use `COVE_HUB_ADDRS=hub.example:443,auto`. When the published port differs from the container port, write only the actual external address.

If the host was installed with an ordinary join code, after updating the hub and node, run `cove hub setup` once more inside the container. On the host, re-authorize with the printed `cove node join --token-stdin` command and the new join code, then have the node connect with the new credential. Creating the domain again does not change the domain, client credentials or the recovery key.

The database and the backup tools in the image both use PostgreSQL 18, and are updated together when the major version is migrated. Deployment details are in [Docker Compose](../docs/architecture/deployment.md#deploying-and-moving-the-hub).

Install (including `--no-start`) and uninstall call `cove node agent-files` to align the global configuration of the agents installed on this computer; a custom binary path can be passed with `--bin`. Uninstall reads `CODEX_HOME` from the plist or systemd unit written at install time; when the record is missing it cleans `.codex` under `--home` (default the current user's home directory).

## Public releases

Use the [release workflow](../docs/releasing.md#apps-in-ci) for all official builds. The owner dispatches `release.yml` on a green `main` commit. The final job verifies the digests, publishes `ghcr.io/powtick/cove-hub:X.Y.Z` for amd64 and arm64, then publishes a single GitHub Release containing the signed backend assets and `THIRD_PARTY_NOTICES.md`. The notarized Mac DMG and its checksum ship by default. Omitting them leaves all five backend targets intact. The release notes identify the verified internal iOS build. Set the GHCR package to Public after its first push and check anonymous pulls.

Each of the five binaries ships with two Ed25519 signatures from the same key. Offline bundles use `<version>/<platform>/{cove,cove.sig,cove.sshsig}`. The hub and node updater verify the raw `.sig`. On stock macOS the installers verify the downloaded binary with the built-in OpenSSH verifier and `.sshsig`. A missing or invalid required signature stops installation. Local dry runs and the offline import commands are in [releasing.md](../docs/releasing.md#dry-runs-and-the-offline-fallback).
