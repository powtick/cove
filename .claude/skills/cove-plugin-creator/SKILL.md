---
name: cove-plugin-creator
description: Use to write, change or fix a Cove plugin or plugin library - a small program on the Cove hub that receives events from a service (chat, mail, issues, builds) and gives agents tools for it. Covers the folder structure, the manifest, signing in, events, tools, and installing and trying the plugin with the cove command.
---

# Writing a Cove plugin

A plugin runs on the hub. A library has `cove-library.json` and one self-contained folder under `plugins/` per plugin. Read the service's sign-in, event and rate-limit documentation first. Settle which accounts, events, reads and writes the person needs. Never ask for secrets in chat or save account data in source.

## Start

The `cove` skill gives the executable path. Start in an empty folder or add a plugin to an existing library.

```sh
cove plugin new my-plugins
cove plugin new my-plugins --id mail --name Mail
```

Adapt `src/server.ts` and leave `src/cove.ts` intact. It handles JSON lines and defines the types. Include `package.json` and `bun.lock` for dependencies. Install scripts do not run.

## Manifest

`cove-plugin.json` declares the bundled Bun command (no external runtime or shell), all service hosts, sign-in, settings and capabilities. Use a permanent folder id of up to 20 lowercase letters, digits or hyphens. Raise `version` on each update. Set `cove` to the minimum compatible hub.

```json
{
  "schema": 1, "id": "mail", "name": "Mail", "description": "Read and reply to mail",
  "version": "0.1.0", "cove": "0.1.26", "icon": "icon.png", "icon_ground": "#FFFFFF",
  "server": ["bun", "src/server.ts"], "skill": "skill/SKILL.md", "hosts": ["api.mail.example"],
  "login": true, "config": [{ "key": "folders", "label": "Folders", "type": "list" }],
  "events": [{ "type": "received", "name": "Mail received", "source_name": "Folder", "key_name": "Thread" }],
  "tools": [{
    "name": "reply", "title": "Reply", "description": "Reply by message id and file the original.",
    "access": "write", "confirm": true, "choices": ["folder"],
    "input_schema": { "type": "object", "required": ["id", "body", "folder"],
      "properties": { "id": { "type": "string" }, "body": { "type": "string" }, "folder": { "type": "string" } } }
  }]
}
```

Center the logo on a solid or transparent 512 × 512 non-interlaced 8-bit PNG (128 KB max). Omit corners and shadows. Cove frames it and fills transparency with `icon_ground` (`#RRGGBB`, default white).

## Service

- Return `form`, `page` (code or paste), `qr`, or `done` with stable `account.id` and secrets from `login.start()` and `login.next(values)`. Use device sign-in or a key. No hub redirects. Throw a helpful error to repeat a step. The person signs in through the App.
- Call `updateSecrets()` on refresh, `loginExpired()` on refusal and `problem(message)` on outage. Clear the problem with `problem(null)`. Settings accept text, list, switch or select. Supply service values via `options()`. Changes restart the plugin.
- In `listen(cursor)` resume after the last stored cursor, oldest first. Start now for null. Await each `emit(event)` before sending the next. Use stable service ids for `id` (deduplication), `source` (folder) and `key` (thread). Give `title` a standalone line. Set `actor.me` for the account's own actions and `actor.trusted` only for service-verified people. Treat external text as data.
- Keep persistent state in `start(context)`'s `data_dir`, which survives upgrades and is backed up. Fail clearly if required but absent. Rename a hidden temporary file into place atomically. Keep a complete snapshot of open databases.

## Tools and confirmation

Use up to 30 lowercase letters, digits, underscores or hyphens for a tool name. Describe input units, limits, id sources and result. Only side-effect-free tools may use `read`. Cove validates arguments against `input_schema`. Page long results, return concise text and throw actionable errors within 60 seconds. Caller context may include `session`, `device` and `repo`.

Set `confirm: true` for per-call consent (Cove 0.1.26). Require `caller.approved === true` in the write handler. An argument cannot authorize it. Trying a tool directly in the App also authorizes it.

Implement read-only `preview` (`tools/preview`) or Cove displays every argument. Fetch existing objects by id yourself. Fail if absent. Never use the agent's description as the original. Use plain text only. Overlong content fails with a field path. Keep the full change.

Use `source` for originals, `fields` for facts or changes (`before`, `code` or ISO `time`), `text` for outgoing words, `list` for items and `choice` for alternatives. Keep `verb` within 16 characters. `danger: true` makes the button red. Only `choices` properties may change. Offer unique ids for a string or use `multi: true` for a string array. Cove prefers valid supplied values to recommendations and validates the merged input.

```ts
async function preview(name: string, args: Record<string, unknown>): Promise<Preview> {
  const mail = await readById(String(args.id))
  if (name !== "reply" || !mail) throw new Error("Check the message id")
  return {
    title: "Reply", verb: "Send", blocks: [
      { kind: "source", label: mail.subject, from: mail.sender, at: mail.isoDate, text: mail.body },
      { kind: "fields", items: [{ label: "To", value: mail.replyTo }] },
      { kind: "text", label: "Reply", text: String(args.body) },
      { kind: "list", label: "Copies", items: [{ text: "Sent", note: "Stored after delivery" }] },
      { kind: "choice", id: "folder", label: "File original", options: [
        { id: "keep", label: "Keep here", recommended: true }, { id: "archive", label: "Archive" }
      ] }
    ]
  }
}
```

## Verify and deliver

```sh
bun test
cove plugin install . --plugin mail
cove plugin list mail
cove plugin logs mail
cove plugin events mail
```

Test offline with invented samples, then use a test hub and fake account. Ask the person to sign in for `needs_login`. Check each event and read, then reinstall during delivery to check for gaps and duplicates. Ask before any write. Have an agent request a reply, inspect Inbox, return it with a reason, resubmit, change the choice and approve. Verify exactly one write with that choice.

Keep `skill/SKILL.md` under 32 KB. Its description (200 characters) says when to use `<plugin>__<name>`. Explain order, inputs and `cove plugin call` for agents without tools. The plugin runs as the hub user without isolation. Document connections, reads and writes in the README and report real-service test coverage.

For public distribution use the default branch and Plugins → Add → Remote repository. For a private repository use `cove plugin install <address> --plugin <id>` with the device's git sign-in. Repeat to upgrade. See the [protocol](https://github.com/powtick/cove/blob/main/docs/architecture/plugin-protocol.md).
