# Writing plugins: manifest, protocol, signing in

For whoever writes a plugin. How the hub installs and runs plugins and gives agents their tools is in [plugins.md](plugins.md). A complete example is `tools/plugin-library/plugins/notes/`; its `src/cove.ts` implements the plugin's side of the protocol in one file without packages, and plugins copy it.

`cove plugin new` writes that example library, or adds a plugin to one. `cove plugin install`, `list`, `events`, `logs` and `call` are what an agent needs to finish it. The skill `cove-plugin-creator` explains the work; the node installs it for the agents next to the `cove` skill.

## 1. The manifest `cove-plugin.json`

The schema is `PluginManifestSchema` in `ops/types/plugin-manifest.ts`.

| Field | Meaning |
|---|---|
| `schema` | `1` |
| `id` | Lower-case letters, digits and `-`, at most 20 characters. The same for every account of one service |
| `name`, `description` | Shown in the app; one language |
| `icon` | 512 × 512 PNG in the folder, at most 128 KB. Center the mark on transparency or a solid square, without rounding or shadows. The hub accepts square 128–1024 px, non-interlaced 8-bit gray, RGB, indexed, gray-alpha and RGBA. |
| `icon_ground` | Optional #RRGGBB behind transparency, white by default. |
| `version` | Three numbers. A higher one in the library is an update |
| `cove` | The oldest hub it runs on |
| `server` | The command, run in the plugin's folder. `bun` means the one inside Cove, so TypeScript needs nothing installed. The Docker image has no Python or Node.js: anything else has to be a program for the hub's platform |
| `skill` | A `SKILL.md` in the folder, at most 32 KB: when and how agents use the tools. Its header needs a `description` on one line, which agents list with the skill's name; Codex leaves it out once there are many skills. Cove sets the `name` |
| `hosts` | The addresses it uses, shown before installing. Not enforced |
| `login` | Whether it needs an account |
| `config[]` | `key`, `label`, `type` (`text`, `list`, `switch`, `select`), `required`, fixed `options` |
| `events[]` | `type`, `name`, `source_name` and `key_name` (what a source and a key are called), `actor`, `prompt`, `sample` |
| `tools[]` | `name` (at most 30 characters), `title`, `description`, `access`, optional `confirm` and `choices`, `input_schema` |

- Unknown fields are ignored. A wrong `schema`, a newer `cove` or a bad field refuses the plugin and names the field; in a library the other plugins are still offered.
- `confirm: true` requires a decision in the app for each invocation from an agent or terminal. Set the manifest's minimum `cove` to `0.1.27` or higher. Refuse the call in the plugin unless `caller.approved === true`. Only the hub sets this field, also when a person explicitly tries the tool in the app. Never take it from `arguments`.
- `access: "read"` says the tool changes nothing outside. It is **not a permission**: every agent can call every tool. It becomes MCP's `readOnlyHint`, by which Codex decides whether to ask and Claude Code runs calls side by side; it tells an agent whether to repeat a call that timed out; and trying another tool by hand in the app asks first. A tool that says nothing counts as a write.

### File arguments

Require Cove 0.1.27. A top-level property can be `{"type":"string","format":"file"}` or `{"type":"array","items":{"type":"string","format":"file"}}`. Tell the agent which files to supply. It gives paths on its own device, absolute or relative to the session directory. File properties cannot be choices.

For both `tools/preview` and `tools/call` each file becomes `{name, size, type, path}`. Size is in bytes and type is a MIME type inferred from content. Read the temporary hub file at `path` only for this call. Never store it, log it, include it in results or modify it. Bytes travel separately and the 2 MB protocol limit still applies.

In a preview list use `{text: f.name, file: f.path}` once per file. The hub checks membership, supplies the name, byte size and type, and replaces the path with an opaque reference for the app. It appends omitted files, including for a tool without a preview. Unknown or repeated paths and cards exceeding the limits fail before approval. A plain text item such as a name from an incoming message has no download.

### An event

`PluginEventInputSchema`: `id`, `at` and `type` and `title` always; `cursor`, `source { id, name }`, `key`, `summary`, `body` (Markdown), `blocks` (optional read-only card blocks), `link`, `actor { id, name, me?, trusted? }` when there is one.

- Events of the same kind share four things: the plugin's `kind`, the account's id, `source.id` and `type`. Ids are compared, never names. Without a `source` the whole account is the source.
- `key` groups updates about the same thing (a thread, a pull request). A stable `source.id` allows a filter to survive display-name changes. Set `actor.me` on your own events to prevent Inbox entries and automation loops. Write a sentence for the title and include the content in `body`. Use a short editable suggestion for `prompt` and a self-contained fictional event for `sample`.
- Use `fields`, `source`, `text` and `list` blocks under the card limits below. A choice or invalid block discards the block list and leaves the event and its body available.
- Text that is too long is cut, not refused: title 200 characters, summary 500, body 64 KB. A link that is not `http(s)` is dropped.

## 2. The protocol

JSON-RPC 2.0 over standard input and output, one message per line, at most 2 MB. Anything else the plugin prints, and all of standard error, goes to its log. A plugin ends when its input closes.

| From | Method | |
|---|---|---|
| hub | `initialize` | `{ protocol: 1, key, account, secrets, settings, data_dir }`; answered within 30 seconds |
| hub | `events/start` | `{ cursor }`: go on after it; `null` the first time, from now on, without history. Sent only when the plugin is signed in and its required settings are there |
| hub | `events/recent` | Optional: the latest few events, read only, shown once after signing in |
| hub | `login/start`, `login/next { values? }` | The next step, or `done` ([§3](#3-signing-in)); `login/cancel` is a notification |
| hub | `config/options { key }` | Optional: the choices of a setting, `{ options: { value, label }[] }`. Without it the person types |
| hub | `tools/preview { name, arguments, caller }` | Optional, side-effect free. May await read-only lookups. If a target cannot be identified, fail the preview. Return a structured [approval card](#approval-cards) within 15 seconds. Include every target and the full content to be acted on. Method not found (`-32601`) selects the tool title and formatted arguments. Other failures stop the call |
| hub | `tools/call { name, arguments, caller }` | An MCP tool result; 60 seconds from dispatch, including approved calls. `caller` is `{ approved?, session?, device?, repo?: { id, name } }`: `device` is a name, `repo.id` the remote address without scheme (`github.com/owner/repo`) or, without a remote, an id of this device's |
| hub | `ping` | Every 30 seconds; two unanswered in a row restart the plugin |
| plugin | `event` | One event. Wait for the hub to acknowledge durable storage before continuing. |
| plugin | `events/batch` | `{ events }`, a nonempty catch-up page within the same line limit. Wait for acknowledgement before sending the next page. The hub validates the entire page, deduplicates service ids, commits it with its last cursor, and groups client updates. A rejected page does not move the cursor. |
| plugin | `secrets/update { secrets }` | A refreshed token |
| plugin | `login/expired` (notification) | The service no longer accepts the credentials |
| plugin | `problem { message }` (notification) | The service cannot be reached; `null` when it works again |

Nothing is lost and nothing comes twice because of two rules: the event and its cursor are stored in one transaction, and `(plugin, event id)` is unique. A repeated event is answered like a new one.

### The data folder

`data_dir` is an absolute path, the same for every version of the plugin. The plugin's own folder is replaced with each update, so nothing is kept there.

- A backup copies the folder while the plugin runs. Write a file under another name and rename it, and keep no open database file without a copy that is whole.
- Names that start with a dot are left out of backups.
- Hubs before this field name none.

## 3. Signing in

The plugin answers `login/start` and every `login/next` with a step:

| Step | Cove shows | Continues |
|---|---|---|
| `form { title?, fields[] }` | Fields; `password` ones hidden | with the values |
| `page { url, code?, paste? }` | A button that opens the page, the code to type there, and with `paste` a field for what the page gives back | with `paste`, once it is filled in, as `values.code`; without, when the plugin answers `login/next` by itself |
| `qr { content, hint? }` | The QR code | when the plugin answers; a new `qr` step replaces an expired one |
| `done { account, secrets }` | — | The credentials are sealed and the plugin restarts with them |

- An error answers a form or a paste: the same step comes back with the message. A step that waits for the service ends after 10 minutes.
- The sign-in is part of `Plugin.login` and pushed like every change: started on the desktop, it can go on on the phone. Whoever answers a step first moves it on (`turn`).
- Signing in again has to be the same account, or it is refused: whatever is set up for this account would silently get another one's events. Signing out first forgets the account.
- There is no OAuth redirect: a service cannot redirect to a hub with a self-signed certificate. Plugins use a code, or a page that gives one back.

## Approval cards

Return `{title,verb,danger?,blocks}` from a read-only preview. The action verb is required and appears as supplied on the button. Keep it short. When the plugin has no preview method, the hub builds a card without `verb` and the app supplies its own localized approval label. Danger changes only the confirm button's color. The hub supplies identity. Text is literal, with no markup, active links or styling. Look up every existing object yourself using its stable id. For example, fetch the original message and sender from IMAP using the mailbox generation and UID. Never take a description of the original from the agent. If identification fails, throw and do not act.

| kind | Contents |
|---|---|
| fields | items with label, value, optional before, optional format (text, code or time). Supply ISO timestamps with zone for time, including before. |
| source | label, external text, optional from and ISO at |
| text | complete outgoing text and optional label |
| list | optional label and items with text, optional note and format (text or code), or a [file](#file-arguments) in a preview |
| choice | id, label, optional multi and options with unique id, label, optional detail and recommended |

Declare editable property names in the tool's choices array. They must be strings or arrays of strings under input_schema.properties. Each can appear once. The app starts with the submitted value when offered, then recommendations. For example, return a choice for slot with options for two available times looked up from the calendar. The hub supplies selected ids and a minimum. It accepts only those offered by that card and rechecks the whole input before claiming execution.

Limits count UTF-16 units after making controls visible. A card allows 512 KiB of UTF-8 JSON including the plugin, account and device names, 64 blocks, 100 items or options per block, 4096 for the title, 16 for the verb, 128 per id, 256 per label, 8192 per field, sender, list text, note or detail, and 131072 per source or text body. An invalid or oversized preview fails with a path. No content is shortened. Text and source bodies preserve tabs and line breaks. Single-line values fold each to a space. The hub shows controls as code points and preserves emoji joiners. It combines invisible padding separated only by spaces or nonbreaking spaces into one marker with the first code point and count (`‹U+200C ×180›`). Bidi controls always get individual markers.

## Multiple accounts (Cove 0.1.29)

One process receives exactly one account through `initialize`. Do not share mutable files outside `data_dir` or bind a fixed port. A login must return the same stable service ID on reauthentication. The hub advertises an extra required `account` selector for multiple identities, accepts an ID or unique name and removes it before preview, validation or execution. If the tool owns that property the hub prefixes underscores until the selector is unused. Service event IDs and source IDs are unchanged at the plugin boundary.
