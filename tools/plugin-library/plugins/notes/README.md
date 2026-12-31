# Notes

An example that needs no service. Sign in with any name, a key that starts with `demo-` and the code `1234`. A key that starts with `demo-short` expires after five minutes, to try signing in again.

- `cove-plugin.json`: what the plugin is, its events, tools and settings.
- `src/server.ts`: what it does.
- `skill/SKILL.md`: when and how agents use its tools.
- `src/cove.ts`: the plugin protocol. Copy it as it is.
- `test/`: `bun test`.

Ask an agent to add a note. In Inbox, choose Personal or Work and press Add. Run list to verify the notebook and the complete text.
