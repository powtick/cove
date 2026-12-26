# Extensions (plugins and connectors)

MVP does not support extensions. This page settles where extensions will live and how they plug in, and what the MVP must leave in place now so later work is not redone. The design draws on Persona's extension system and herdr's mods and herdr-hub, and on the lessons they recorded.

The hub's own features (push, scheduled tasks, IM channels, backup) are not extensions but built-in modules that can be switched on and off, see sections 9 and 10.

## 1. Location

An extension is another kind of hub caller, alongside clients, agents in sessions, the command line in terminals outside Cove, and scheduled tasks (see the identity matrix in [Architecture overview](overview.md#one-set-of-operations-many-entry-points)); its requests also pass through the hub's gateway first (see [operations.md](operations.md)). It can call only the unified operation set (`ops/`), and has no other entry point.

- **Where it runs**: on the hub's device, as a child process of the hub. The manifest reserves the field `where: hub | node`, so it can later run on a specified node (reading something local to one device).
- **How it communicates**: standard input and output, one JSON-RPC message per line. On startup the hub sends `initialize` with configuration, secrets, granted permissions and enabled contribution points; the hub calls extensions with `<contribution-point>.<method>`; extensions also call Cove operations through this channel, without a separate HTTP token, so they never share the app's interface or get mistaken for a client.
- **What to write it in**: any program that can read and write standard input and output; TypeScript ones run on the hub's bundled Bun.

## 2. Manifest `cove-extension.json`

- Name, version, the required Cove interface version range (corresponding to the schema version exported from `ops/`), and the start command.
- Contribution points; configuration fields (a subset of JSON Schema, which both clients can render as a settings form); secret fields (names only); requested permissions.
- **Forward compatibility**: unrecognized fields are ignored; an unrecognized contribution point only disables that one item with the reason stated, rather than rejecting the whole install; display information such as icons and descriptions lives separately and may be absent.

## 3. Permissions

- Each operation in `ops/` corresponds to a permission (read sessions, write sessions, answer cards, control sessions, modify worktrees, send notifications …). Tests ensure every newly added operation has a permission assigned.
- Installation lists the requested permissions, and installs only after the user confirms; grants are recorded per "this version of this extension". An upgrade that adds permissions requires re-confirmation; an upgrade that removes them takes effect automatically.
- When operations are later split finer and new permission requirements are added, old installs automatically receive grants for the part they were already using, and are not silently cut off.
- **Record clearly who did what**: operation audit, card receipts and letters all state which client, which session's agent, which scheduled task, or which extension. There is no extra restriction on which cards an extension may answer (same as agents, see [Between agents](agent-comms.md)), but a receipt shows at a glance who answered. Cards reserve a "humans only may answer" marker, unused for now.

## 4. Contribution points

Add a new contribution point only when two extensions both need the same piece. These are designed first:

| Contribution point | What it does |
|---|---|
| `events` | Subscribe to pending, completed, error, state-changed and letters. Notify only, never intercept; reuses the `cove events` event stream (numbered, with a snapshot when it falls behind) |
| `channel` (IM connector) | Connect a third-party IM to the channel interface in section 10. Turn, card and follow logic for sessions stays in the hub; the hub hands the extension a neutral message model (text, or a card with options), and the extension only translates to and from a specific IM format, handing received messages back to the hub. The user's own messages and others' messages queue separately, so others' messages can neither crowd out nor block the user's |
| `tools` (later) | Add commands, MCP tools and skills to agents in sessions |

Scheduled tasks and webhook tasks are not extensions: scheduled tasks are a built-in module (section 9), and webhook tasks are the hub's own operations.

## 5. Lifecycle and state

- **Install**: from a local directory or a git address. Preview the manifest and permissions first, and on confirmation install into the extensions directory under the hub data directory (separated by name and version).
- **Upgrade**: old and new versions side by side; if the new version does not start within 30 seconds or fails its health check, fall back to the old version automatically.
- **Uninstall**: has a separate preview interface listing what will be deleted; the delete interface does not also do the checking.
- **Running**: started at hub startup or on first call; restarted with backoff when it crashes; each call times out after 30 seconds.
- **State**: unknown (unreadable), not configured, disabled, running, errored. "Unknown" is not treated as "just installed", and when settings cannot be read no existing state is changed.
- **Health**: look at the last successful send/receive time, not just whether the process exists.
- **Extension storage**: the hub gives each extension a small key-value store (in Postgres), with version-compared writes; long tasks keep progress there and continue after an interruption.
- **Settings**: merged by field with version comparison, so two clients editing at once do not overwrite each other.

## 6. Secrets and isolation

- **Secrets**: stored encrypted by the hub, write-only and never read back (the interface only says whether one is set); handed to the extension at startup, never logged, and invisible to other extensions.
- **No isolation for now**: installing an extension is installing a program, and it can read and write files and reach the network on the hub's device; the install UI states this explicitly. What it can do inside Cove is governed by the operation layer's permissions. Add sandboxing when third-party extensions exist.

## 7. UI

No UI plugins (two clients would mean two sets of runtime). Both clients render only a uniform few things: the extension list (name, state, the health line), settings forms generated from configuration fields, the permission list, and a log entry. Messages coming in from IM are shown in the session as usual with their source indicated, recorded in ABP's `ext` (`_cove.origin`).

## 8. What the MVP does now (leaves room)

1. Each operation corresponds to a permission, and tests ensure none is missed.
2. Operation audit, card receipts and letters reserve an "extension" kind among their "who did it" types.
3. The `cove events` event stream: numbered, with heartbeats, and a snapshot when it falls behind.
4. Export schemas from `ops/`.
5. Reserved: the extensions directory under the hub data directory, `ext_`-prefixed table names in Postgres, the message source field `_cove.origin`, and the card's "humans only may answer" marker.

The MVP does not do: the extension runtime, installation, any contribution point, or extension-related UI.

## 9. Built-in hub modules

The push module in `hub/modules/push/` generates desktop events and iOS encrypted bodies from committed turns and cards, and provides the `/notify` event stream with heartbeats plus the `POST /presence` bound to that stream; the persisted notification and receiver model is in `hub/db/repos/notification-model.ts`, shared by repositories and push.

Push, scheduled tasks, IM channels and backup are each a hub module. Unlike third-party extensions, they are released with the hub, run in the hub process and use the operation layer directly.

- **Switches**: switched in the hub configuration (`modules`, see [deployment.md](deployment.md#hub-configuration)). Push, automations and backup are on by default; IM channels are off until they are built. Core features such as sessions, devices, pairing and attachments are not modules and are always on.
- **Clients show what is on**: the hub lists the enabled modules in the `_cove/hello` reply (`modules`, see [api.md](api.md#2-version-negotiation-and-connection-setup)), and clients render pages and settings, and subscribe to topics, only for those modules; a disabled module's page does not appear at all.
- **Disabled modules**: their operations all return the fixed error `module_disabled { module }`, no half-working. The table's `module` field registers each item's ownership, with core operations filled with `null` and notification preferences and presence belonging to `push`; `domain/update_settings` checks backup settings by `key`, see the operation table ([operations.md](operations.md#2-operation-table-ops)).
- The push module takes events from the hub's committed timeline and assigns them uniformly to the desktop stream or the phone to-do. Dialog confirmations and other pending cards share the notification switch, and after the notification is tapped the request is handled in the session. When a dialog's title or the final reply arrives late, the original notification is silently updated. When disabled, backlog tasks are cancelled and requests elapsed during the shutdown are remembered; after re-enabling it continues from new notifications. See [Push rules](push.md).
- **Modules talk only through the event bus**: they do not call other modules directly, only through the hub's event bus (for example push and the IM channel both subscribe to "session pending" and "turn ended"). Turning one off leaves the others running. One exception: automations hand the notification of a run no session tells about straight to push (`hub/schedules/wire.ts`), which sends none while it is off.

## 10. IM channels

The IM channel is a built-in hub module (section 9) that lets the user talk to sessions inside an IM.

- **One generic channel interface**: a session's messages and cards are sent to the bound chat; replies in the chat become `session/prompt` for this session, and buttons on cards become `interaction/respond`, going through the same operations as clients, the same gateway and the same source stamping.
- **The first implementation is Feishu**, done in M5; how binding works and what messages and cards look like will be decided when M5 starts. Future IMs are added through the same interface, and third-party ones go through the `channel` contribution point in section 4.

## 11. Sources of lessons

- Persona: the extension's token shared the app's interface, and the extension's "allow" was recorded as the user's own; a non-user "always allow" became a permanent grant; adding a permission requirement to an event silently broke old extensions; manifest parsing was too strict and an old hub rejected the whole install; a failed settings read was treated as just-installed and wiped valid state; the process was running but the connector had long been dead; the delete interface was used for checking; concurrent saves overwrote each other; guest messages crowded out the user's dedupe records and pending cards; a one-off repair had no progress and never finished; the specification swelled to thousands of lines, and the first IM extension copied hundreds of lines from another.
- herdr: all mods shared one runtime, and one memory blowup took everything down; hot reload did not clean up old code; UI plugin interface demands piled up with high maintenance cost.
