# Contributing to Cove

Thanks for your interest. Cove is a personal workbench with a deliberately narrow scope: read [product.md](docs/product.md) (what Cove does and deliberately does not do) and the [roadmap](docs/roadmap.md) before proposing a feature.

## Before you start

- **Bugs**: open an issue with the bug template: what you did, what you expected, what happened, and the versions the template asks for. Use sample data only in screenshots and logs.
- **Features and larger changes**: open an issue first and wait for a maintainer to agree on the approach. A pull request for something that is out of scope or conflicts with a [decision](docs/decisions.md) will be closed.
- **Security vulnerabilities**: never in a public issue. Follow [SECURITY.md](SECURITY.md).
- Small fixes (typos, broken links, an obvious bug with a test) can go straight to a pull request.

## Setting up

Follow [README → Build from source](README.md#build-from-source). It lists the tools and versions you need and the commands that get the mock hub and the apps running on your computer.

## Making a change

[AGENTS.md](AGENTS.md) is the single page of rules for every contributor and their coding agents: the directory layout and module boundaries, which gates to run for which change, how docs, language and commits work, and where each kind of rule is written down. Read it before your first change. The sources you will need most:

- **Code**: [conventions.md](docs/architecture/conventions.md), including tests and new dependencies.
- **Interface work** on the desktop or iPhone app: [design/README.md](design/README.md).
- **The Agent Bridge Protocol** in `abp/`: its own rules in [abp/AGENTS.md](abp/AGENTS.md).
- **Shipping your own build** of the hub, nodes and apps from a fork: [Publishing your own build](docs/releasing.md#publishing-your-own-build).

## Commits and pull requests

- Write documentation, code comments, development-tool messages, branch names and commit summaries in English; commits look like `type(scope): English summary`. The exceptions and the full rules are in [AGENTS.md](AGENTS.md#docs-language-and-commits). Common commit types are `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `build`, `ci` and `chore`; the scope is the area you changed (`hub`, `node`, `desktop`, `ios`, `abp`, `design`, `docs`, …). Branch from `main`, for example `fix/hub-resubscribe`.
- Before you push, run the gates for everything your branch touches (the table in [AGENTS.md](AGENTS.md#gates)) and fill in the pull request template. CI runs the jobs for the areas you changed, but not `bun run design:regress`; for a first-time contributor, the workflow may wait until a maintainer approves it.
- Keep pull requests focused. Interface changes need screenshots or a short recording of both clients, made with the sample data.
- A maintainer reviews every pull request. Expect questions; changes are merged once the gates pass and review is done.

## License and conduct

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE). Contributions to `abp/` are licensed under [its own MIT License](abp/LICENSE). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
