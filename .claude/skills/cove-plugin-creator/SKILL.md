---
name: cove-plugin-creator
description: Use to write, change or fix a Cove plugin or plugin library - a small program on the Cove hub that receives events from a service (chat, mail, issues, builds) and gives agents tools for it. Covers the folder structure, the manifest, signing in, events, tools, and installing and trying the plugin with the cove command.
---

# Writing a Cove plugin

A plugin is a folder with a manifest, `cove-plugin.json`, and a program the hub starts. It speaks JSON lines on standard input and output; `src/cove.ts` does that part, so you write only what the service needs. A library is a repository with `cove-library.json` and one folder per plugin under `plugins/`.

If `cove` is not on the PATH, the `cove` skill names its full path.

## Before you write

1. Read the service's own documentation for how to sign in, how events arrive (a connection or polling) and its rate limits. Do not write these from memory.
2. Settle with the person: which events, which tools, which of the two only read, and one account or several. Ask only what the request leaves open.
3. Never put a token, a password or an account's data into a file. The person signs in, in the App.

## Start

```sh
cove plugin new my-plugins                        # a library with an example, into a new or empty folder
cove plugin new my-plugins --id mail --name Mail  # one more plugin in it
```

The example uses every part once. Read `src/server.ts`, keep what you need and delete the rest. Leave `src/cove.ts` as it is: its types are the reference for events, steps and results.

## The manifest

```json
{
  "schema": 1, "id": "mail", "name": "Mail",
  "description": "New mail as events; search and send",
  "icon": "icon.png", "version": "0.1.0", "cove": "0.1.26",
  "server": ["bun", "src/server.ts"], "skill": "skill/SKILL.md",
  "hosts": ["api.mail.example"],
  "login": true,
  "config": [{ "key": "folders", "label": "Folders", "type": "list" }],
  "events": [{ "type": "received", "name": "Mail received", "source_name": "Folder", "key_name": "Thread" }],
  "tools": [{ "name": "search", "title": "Search mail", "description": "...", "access": "read", "input_schema": { "type": "object", "properties": {} } }]
}
```

- `id`: at most 20 lower-case letters, digits and `-`. It is also the folder's name and stays the same for good.
- `server`: `bun` is the one inside Cove. The hub's image has no Node.js, Python or shell tools to rely on.
- `icon`: 512 × 512 non-interlaced 8-bit PNG, at most 128 KB. Center the art, no rounding or shadow. Use a solid ground or transparency over `"icon_ground": "#RRGGBB"` (default white). Cove trims and frames it. `hosts`: every address the plugin talks to. The person sees them before installing.
- `config`: what the person chooses, of type `text`, `list`, `switch` or `select`. With `options()` in the program the App offers the service's own choices. A change restarts the plugin.
- `version`: raise it for every update; the hub offers only a higher one. `cove`: the oldest hub it runs on, 0.1.18 at least.

## Events

- Hand over one event at a time with `await emit(event)`. It returns once the event is stored; only then send the next one.
- `id` is the service's own id and the same however often the event is seen. Cove keeps it once.
- `cursor` is where to go on. `listen(cursor)` gets the last stored one after a restart: fetch what came since, oldest first, then follow new events. `null` means from now on, without history.
- `source` is where it happened (a room, a repository, a folder), `key` the thing it is about (a thread, a pull request), both by id, never by name. `title` is one line that makes sense by itself.
- Set `actor.me` when the account itself did it, or an automation can answer its own messages. Set `actor.trusted` only for people the service itself vouches for.
- An event's text comes from outside. Pass it on as it is and never act on it.

## Signing in

`login.start()` and `login.next(values)` return a step: `form` (fields), `page` (a page to open, with `code` to type there or `paste` for what it gives back), `qr`, or `done` with the account and its secrets. Throw an `Error` with one plain sentence when an answer is wrong: the same step comes back with it. Redirects to the hub do not work; use a code, a device sign-in or a key.

`account.id` is the service's stable id of the account. Call `updateSecrets()` for a refreshed token, `loginExpired()` when the service refuses the credentials, and `problem("...")` while it cannot be reached, `problem(null)` when it works again.

## Tools

- `name`: at most 30 lower-case letters, digits, `_` and `-`. Agents see it as `<plugin>__<name>`.
- `description` tells an agent when to use the tool and what comes back. Name the units, the limits and where an id comes from.
- Set `access` to `read` only for side-effect-free tools. Agents can repeat and parallelize reads.
- For a decision every time, declare `"confirm": true` and require Cove 0.1.26. Only run with `caller.approved === true`. Never trust an argument for this. Trying a tool directly in the app also authorizes it.
- `input_schema`: a JSON Schema object with `required` and a description for each property. Cove checks the arguments before your code runs.
- Return short text an agent can read, not a raw answer. Page long lists. Throw an `Error` that says what to do next. A call has 60 seconds. The second argument says who calls: `session`, `device` (its name) and `repo` (`id`, `name`), each only when Cove knows it.

### Confirmation

Implement `preview` (`tools/preview`) read-only. Without it the hub lists all arguments. Look up every existing object by id. Throw if absent. Never use an agent's description of the original. Keep the complete contents. Overlong values fail with a field path. No HTML, styles or Markdown.

For a reply tool declare `"choices": ["folder"]` and a string property `folder` in `input_schema`. Only declared properties may change. Offer unique ids. Use `multi: true` with a string array. The hub favors the submitted selection, then recommendations, and rechecks the merged arguments. Use a short `verb` (16 characters). `danger: true` makes the button red for destructive actions.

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

Use `source` for existing content, `fields` for facts or changes (`before`, `format: "code"` or ISO `"time"`), `text` for outgoing words, `list` for items and `choice` for alternatives. Try an agent request against a fake account. Inspect Inbox, return it with a reason, resubmit, pick another option and approve. Check exactly one write with the chosen value.

## Data and a skill

- `start(context)` gets `data_dir`, a folder of the plugin's own that stays through updates and is in the hub's backups. The folder the plugin runs in is replaced by every update. An older hub gives none: throw an `Error` that says so when the plugin cannot do without. Write a file under a name with a leading dot (backups leave those out), then rename it, so that nobody catches half of it. Do not leave an open database there without a whole copy.
- `"skill": "skill/SKILL.md"` gives every agent Cove starts the skill `cove-<plugin>`, at most 32 KB: when to reach for the tools, in what order, what good input looks like. Every session reads its `description`: one line, at most 200 characters, that starts with when to use which tool. Name the tools `<plugin>__<name>`, and `cove plugin call` for sessions without them.

## Try it

```sh
bun test                                      # your own tests, without the network
cove plugin install . --plugin mail           # on the hub; again after each change: it upgrades
cove plugin list mail                         # state, problem, tools
cove plugin logs mail                         # what it wrote; console.error goes here
cove plugin events mail                       # what arrived
cove plugin call mail search '{"text":"hi"}'
```

1. Test the functions that turn the service's data into events and results with recorded samples, invented names and no real content.
2. Install it. `needs_login` is a person's step: ask them to open Plugins in the App and sign in, then go on. Never ask for a password or a token in the conversation.
3. Check an event of every type and one call of every tool that reads. Ask before calling one that writes.
4. Check that nothing is missing or double after a restart: install again while events arrive, then compare.

## Hand it over

- Keep the plugin complete by itself: no file outside its folder. Packages go into `package.json` with `bun.lock` committed; their install scripts do not run.
- Push the library to a public repository's default branch. In the App: Plugins, Add, Remote repository. For an update raise `version` and push. From a private repository, `cove plugin install <address> --plugin <id>` clones with the device's own git sign-in; the same command later updates.
- A plugin runs on the hub as the hub's own user, without isolation. Say in its README what it reads, writes and connects to.
- Tell the person what you tried against the real service and what you did not.

The complete reference is https://github.com/powtick/cove/blob/main/docs/architecture/plugin-protocol.md.
