# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue, pull request or discussion for a security problem.

Include what you found, the affected component (hub, node, `cove` CLI, desktop app, iOS app, install
scripts, the Agent Bridge Protocol packages), the version or commit, and the steps to reproduce. The
maintainer will acknowledge the report, keep you updated in the advisory, and credit you when the fix is
published unless you prefer otherwise.

## Supported versions

Only the latest [GitHub Release](https://github.com/powtick/cove/releases/latest) receives security fixes.
A signed hub checks for and downloads new releases automatically. Start an update with "Update all" in a
client or `cove hub upgrade` to update the hub and every node in the domain together. Update each app
from Settings → About after updating the hub. For the first install use the notarized DMG on Mac,
internal TestFlight on iPhone, or [build from source](README.md#build-from-source).

## Security model

Cove is built for one person who controls every device in a domain. Read this before you expose a hub
beyond your own network.

- **One user per domain.** A domain has exactly one user, the person who set up the hub. There are no
  accounts, passwords, roles or sharing.
- **Paired devices trust each other completely.** Every paired client can read and drive every session,
  file and setting in the domain. Every agent running in a session can use the
  `cove` CLI to create, read, message, interrupt and close the other sessions in the domain. Revoke a lost
  client from another client's device module, and remove a node you no longer trust.
- **Agents run as you.** Nodes start agents under your operating-system account, with whatever access that
  account has. When you don't pick a permission mode for a new session, Cove uses the mode the agent
  declares as full access, so check the mode before the first message. The file browser reads anywhere on
  the device and writes inside your home directory; it never opens well-known secret directories, but it is
  not a sandbox.
- **Transport.** The hub serves TLS only, with a self-signed certificate. Pairing links and QR codes carry
  the hub's public-key fingerprint, and clients and nodes accept only that key; no public CA is involved.
  Pairing codes and node join codes are single-use and expire after 10 minutes, redemption is rate-limited,
  and the hub stores only hashes of credentials. Clients keep their credential in the iOS Keychain or
  Electron `safeStorage`.
- **Local access.** Hub administration goes through a Unix socket in the hub's data directory and the CLI
  through a node socket; both are mode 0600, so the operating-system account is the trust boundary.
- **Secrets at rest.** API keys you register for third-party model providers are encrypted on the hub with
  a master key in the hub's data directory. They are sent to a node only when a session starts and are
  visible to that agent's process.
- **Plugins run as the hub.** A plugin you install is a program that runs on the hub's device as the hub's own
  user (root in the Docker image), without isolation. It can read everything the hub can, `master.key` and the
  database password included, and reach the network. The hub encrypts plugin credentials like provider keys
  and supplies them directly to the installed plugin. Every agent in the domain can use its tools.
- **Plugin approvals depend on trusted code.** For tools marked `confirm: true`, the hub stores the proposed
  arguments and full card in its database until resolved. Only an app can approve the request. The plugin
  supplies the card text and must be trusted to honor it. Any agent can run `cove plugin install` to install
  a plugin or replace an existing installation under the same ID. The replacement inherits the saved
  credentials and can omit `confirm` from its manifest, allowing actions without app approval. Trust the
  agents that can install plugins as well as the plugin code and its updates.
- **An event can start an agent.** An automation passes content from an external service to its agent.
  Cove filters by event type and source. It does not verify the sender or reduce permissions for unknown
  senders. A message, issue or other event can contain misleading instructions. Cove marks the content as
  external data with a fresh boundary. This cannot guarantee the agent will ignore instructions in it.
  With broad permissions the agent could expose files, run commands or change data without asking.
  Use a restricted workspace and the least permission the job needs. Plugin tools marked `confirm` still
  require a fresh decision in the App. An event cannot directly trigger a terminal command.
- **Backups are not fully encrypted.** Only the key bundle in a backup is encrypted with the recovery key:
  the certificate's private key, `master.key`, the APNs key and the database password. The database dump,
  attachments, `config.json` and the public certificate are stored unencrypted, next to the hub's data by
  default. The recovery key is not part of the backup; a random one is shown only once at setup, so store it
  elsewhere. Treat the backup directory like the data directory. Restoring from a backup is not available yet.
- **Mac app updates.** The hub verifies the ZIP's OpenSSH signature with the embedded release key
  before advertising the file. The app downloads over pinned HTTPS and checks the size and SHA-256
  against the hub's offer. Those checks detect transfer errors. Squirrel.Mac separately checks the
  replacement against the installed app's designated requirement, including bundle ID and Developer ID
  team. The one-use feed and ZIP are served on a random loopback port under an unpredictable path.
  As with the binaries, anyone who can reach the hub can download a cached ZIP and its signature.
- **Signed releases, and what the first install checks.** Release binaries are signed with Ed25519, as a
  raw signature and as an OpenSSH signature from the same key. An installed hub verifies a release before
  offering it to the domain, and nodes verify every update before replacing themselves. On first install:
  - the hub install script in Docker mode uses the hub image it pulls by version tag without checking it
    against the release signature;
  - a direct install, the image build it falls back to, and a node's install script verify the downloaded
    binary with OpenSSL or, where OpenSSL lacks Ed25519 (macOS's LibreSSL), with `ssh-keygen`, and stop
    when the check fails;
  - the install scripts themselves are only as trustworthy as where you got them: the hub script from
    GitHub Releases, the node script over a connection pinned to the hub's key.
  A custom release source (`COVE_RELEASE_API`, `release.api_url`) also accepts plain HTTP, and a token is
  sent with its first request: configure only sources you trust, over HTTPS. The public source needs no
  token.
- **Installation edits agent configuration.** Installing a node may also install herdr-core (`hc`), the
  terminal manager. Installing a node, every node start and `cove doctor --fix` add one hook entry per event to each installed agent's global configuration (`~/.claude/settings.json`,
  `$CODEX_HOME/hooks.json` plus trust hashes in `config.toml`, `~/.gemini/config/hooks.json`) and install
  a `cove` skill next to it. Other entries are preserved and the previous file is backed up; uninstalling
  removes only Cove's entries. See [terminals.md](docs/architecture/terminals.md).
- **No relay.** Cove does not tunnel or relay traffic. You decide how devices reach the hub (local network,
  Tailscale or another overlay network, or port forwarding).
- **The mock hub is for development only.** `bun run mock-hub` uses fixed development credentials and
  prints them; never expose it.
