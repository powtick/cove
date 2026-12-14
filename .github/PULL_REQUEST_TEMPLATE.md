## What and why

<!-- What this pull request changes and why. Link the issue it addresses. -->

## Checks

<!-- Gates are listed in AGENTS.md. Tick what you ran; say why if something does not apply. -->

- [ ] `bun run check`
- [ ] Swift gates in `apple/` (`swift test`, `swift format lint --strict -r App Sources Tests Package.swift NotificationService`), if `apple/` changed
- [ ] `bun run abp:check`, if `abp/` changed
- [ ] `bun run design:regress`, if the interface changed

## Also

- [ ] Docs that describe the changed behavior are updated in the same commit
- [ ] Interface changes cover both the desktop and the iPhone app, each in its own idiom
- [ ] Screenshots or recordings attached for interface changes, using sample data only
- [ ] Commit summaries follow `type(scope): summary` in English
