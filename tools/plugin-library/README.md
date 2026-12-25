# My plugins

A [Cove](https://github.com/powtick/cove) plugin library. Each folder under `plugins/` is one plugin.

- **Install**: in Cove, open Plugins, choose Add, then Remote repository, and paste this repository's address. For a folder on your computer choose Local folder.
- **Update**: raise `version` in the plugin's `cove-plugin.json` and push to the default branch. Cove looks for new versions once a day and when you open Plugins.
- **Another plugin**: `cove plugin new .` adds one.

Plugins run on your hub as the hub's own user. Install only what you trust, and never put credentials into the repository: Cove asks for them when you sign in.
