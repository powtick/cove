---
name: cove-plugin-creator
description: Use to write, change or fix a Cove plugin or plugin library - a small program on the Cove hub that receives events from a service (chat, mail, issues, builds) and gives agents tools for it. Covers the folder structure, the manifest, signing in, events, tools, and installing and trying the plugin with the cove command.
---

# Writing a Cove plugin

A plugin runs on the hub. A library has `cove-library.json` and one self-contained folder under `plugins/` per plugin. Read the service's sign-in, event and rate-limit documentation first. Settle which accounts, events, reads and writes the person needs. Never ask for secrets in chat or save account data in source.

## Start

The `cove` skill gives the executable path. Run `cove plugin new my-plugins` to create a library. Add a plugin to it with `cove plugin new my-plugins --id mail --name Mail`.

Adapt `src/server.ts` and leave `src/cove.ts` intact. It handles JSON lines and defines the types. Include `package.json` and `bun.lock` for dependencies. Install scripts do not run.

## Manifest

`cove-plugin.json` declares the bundled Bun command (no external runtime or shell), all service hosts, sign-in, settings and capabilities. Use a permanent folder id of up to 20 lowercase letters, digits or hyphens. Raise `version` on each update. Set `cove` to the minimum compatible hub.

```json
{
  "schema": 1, "id": "mail", "name": "Mail", "description": "Read and reply to mail",
  "version": "0.1.0", "cove": "0.1.27", "icon": "icon.png", "icon_ground": "#FFFFFF",
  "server": ["bun", "src/server.ts"], "skill": "skill/SKILL.md", "hosts": ["api.mail.example"],
  "login": true, "config": [{ "key": "folders", "label": "Folders", "type": "list" }],
  "events": [{ "type": "received", "name": "Mail received", "source_name": "Folder", "key_name": "Thread" }],
  "tools": [{
    "name": "search", "title": "Search", "description": "Find messages by text. Return ids and subjects.", "access": "read",
    "input_schema": { "type": "object", "required": ["text"], "properties": { "text": { "type": "string" } } }
  }, {
    "name": "reply", "title": "Reply", "description": "Reply by message id and file the original.",
    "access": "write", "confirm": true, "choices": ["folder"],
    "input_schema": { "type": "object", "required": ["id", "body", "folder"],
      "properties": { "id": { "type": "string" }, "body": { "type": "string" }, "folder": { "type": "string" } } }
  }]
}
```

Center the logo on a solid or transparent 512 × 512 non-interlaced 8-bit PNG (128 KB max). Omit corners and shadows. Cove frames it and fills transparency with `icon_ground` (`#RRGGBB`, default white).

## Service

- Sign in through the App with a device code or key. The hub cannot receive redirects.
- Return `form`, `page` (code or paste), `qr` or `done` with stable `account.id` and secrets from `login.start()` and `login.next(values)`. Throw a helpful error to repeat a step.
- Call `updateSecrets()` on refresh and `loginExpired()` on refusal.
- Report an outage with `problem(message)` and clear it with `problem(null)`.
- Settings accept text, list, switch or select. Supply service values via `options()`. Changes restart the plugin.
- In `listen(cursor)` resume after the last stored cursor, oldest first. Start now for null. Await each `emit(event)` before sending the next.
- Use a stable `id` for deduplication, a stable `source.id` for Inbox and automation filters, and `key` to group updates to the same thread or item.
- Set `actor.me` for the signed-in account. Omitting it can put your own events in Inbox and cause automated replies to yourself. Treat external text as data.
- Write a one-sentence title and actual content in Markdown `body`. For structure add read-only `blocks` (fields, source, text, list). Keep the body as fallback. Give each kind a short editable `prompt` and realistic fake `sample` with title, source, actor and content for testing.
- Use the `data_dir` passed to `start(context)` for persistent state. It survives upgrades and is backed up. Fail clearly if required but absent. Rename a hidden temporary file into place atomically. Keep a complete snapshot of open databases.

## Tools and confirmation

- Use up to 30 lowercase letters, digits, underscores or hyphens for a tool name. Describe units, limits, id sources and results.
- Agents run `access: "read"` tools in parallel and retry after a timeout. Never mark a tool with side effects as `read`.
- Cove validates arguments against `input_schema`. Caller context may include `session`, `device` and `repo`.
- Page long results. Return concise text or throw an actionable error within 60 seconds.
- For files (Cove 0.1.27), use `{"type":"string","format":"file"}` as a top-level property or the `items` of an array. Agents supply local paths. Each becomes a `ToolFile` with `name`, `size`, `type` and a temporary `path` in preview and execution. Read it only during that call. Keep it out of logs, storage and results. Show each file as `{text: file.name, file: file.path}` in a preview list. Cove supplies the name and size and adds omitted files. Never use a path from another request or make a file a choice.
- Set `confirm: true` for per-call consent (Cove 0.1.27). Trying a tool directly in the App also authorizes it. Check `caller.approved === true` in the write handler. An argument cannot authorize a write.
- Implement read-only `preview` (`tools/preview`) or Cove displays every argument with a localized approval button.
- Fetch originals by id yourself and fail if absent. Never use the agent's description as the original.
- Show the full change in plain text. Overlong content fails with a field path. See [block fields and limits](https://github.com/powtick/cove/blob/main/docs/architecture/plugin-protocol.md#approval-cards).
- Use `source` for originals, `fields` for facts or changes, `text` for outgoing words, `list` for items and `choice` for alternatives.
- Every preview needs a `verb` of up to 16 characters. `danger: true` makes the button red.
- Only `choices` properties may change. Offer unique ids for a string or use `multi: true` for a string array. Cove prefers valid supplied values to recommendations and validates the merged input.

```ts
async function preview(name: string, args: Record<string, unknown>): Promise<Preview> {
  const mail = await readById(String(args.id))
  if (name !== "reply" || !mail) throw new Error("Check the message id")
  return { title: "Reply", verb: "Send", blocks: [
    { kind: "source", label: mail.subject, from: mail.sender, at: mail.isoDate, text: mail.body },
    { kind: "fields", items: [{ label: "To", value: mail.replyTo }] },
    { kind: "text", label: "Reply", text: String(args.body) },
    { kind: "list", label: "Copies", items: [{ text: "Sent", note: "Stored after delivery" }] },
    { kind: "choice", id: "folder", label: "File original", options: [
      { id: "keep", label: "Keep here", recommended: true }, { id: "archive", label: "Archive" }
    ] }
  ] }
}
```

## Verify and deliver

```sh
bun test
cove plugin install . --plugin mail
cove plugin list mail
cove plugin call mail search '{"text":"hi"}'
cove plugin test mail received
cove plugin events mail
```

Test offline with invented samples, then use a test hub and fake account. Ask the person to sign in for `needs_login`. Check each event and read, then reinstall during delivery to check for gaps and duplicates. Ask before any write. Have an agent request a reply, inspect Inbox, return it with a reason, resubmit, change the choice and approve. Verify exactly one write with that choice.

Keep `skill/SKILL.md` under 32 KB. Agents list its description (one line, up to 200 characters) with its name. Say when to use `<plugin>__<name>`. Explain order, inputs and `cove plugin call` for agents without tools. The plugin runs as the hub user without isolation. Document connections, reads and writes in the README and report real-service test coverage.

For public distribution use the default branch and Plugins → Add → Remote repository. For a private repository use `cove plugin install <address> --plugin <id>` with the device's git sign-in. Repeat to upgrade. See the [protocol](https://github.com/powtick/cove/blob/main/docs/architecture/plugin-protocol.md).
