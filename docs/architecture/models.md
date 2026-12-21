# Model access

This document defines what agents log in with and how third-party model services are connected: subscription login and installing agents, provider and model registration, key storage, how launch parameters are assembled, what the session records, and switching mid-way. The session launch flow is in [sessions.md](sessions.md), and the UI belongs to [design/](../../design/README.md).

## 1. Two sources

- **Subscription**: the agent's own login (Claude, ChatGPT, Google accounts). Credentials stay only on that device; Cove does not read, store or forward them.
- **Third-party services**: model services registered in the app or via the CLI (a vendor's endpoint plus key). Keys are stored on the hub, and sent only to the device that needs them when a session is opened.

In each agent's menu, "Subscription" comes first, followed by the services usable with this agent. agy supports only official (Google) login, and its menu has only "Subscription".

A new session's permission mode, model and thinking level are published by the node as the agent's startup configuration in `hosts/list`. Clients look up the host in `hosts/list` by the device's `node.host_id`. The choices for model and thinking level come from `config[].choices`. The node reads the local model settings and the available model catalog and does not report the raw configuration or credentials. When a new session specifies no permission mode, it launches with all permission modes the adapter marks as allowed (Claude Code `bypassPermissions`, Codex `full-access`, agy `bypass`). If model catalog probing temporarily fails, recognizable local options are kept, and the next probe can restore the catalog; clients do not guess a default on the agent's behalf, and a new session passes an explicit choice in `session/create.config` (the initial choice is in section 7). Live configuration on a running session follows the native echo, and a menu that requires idle rejects while busy; configuration that needs a resume waits for idle, then resumes the same session in place.

## 2. Subscription login and installing agents

- **The hub records only state**:
  - one row per agent per device: login method, expiry time.
  - the node periodically runs the agent's own status command (`claude auth status`, `codex login status`, `agy login --status`) and reports the result to the hub. `agy login --status` is judged by exit code: 0 logged in, non-zero not logged in.
  - if the status command cannot start or times out, the state is recorded as "unknown".
- **Probe automatically, no manual registration**:
  - the node finds agents along the login shell's `PATH`, probes path, version and login state, and reports to the hub. Concurrent refreshes, including the periodic check, share one probe so a blocked configuration read cannot accumulate across ticks.
  - the node's ABP `bridge.lifecycle@1` agent list and the hub's launch checks use the same probe rules. A missing installation gives `not_installed`. Required or expired login gives `auth_required` unless a service supplies credentials. Unknown login or a missing probe leaves the launch to Bridge.
- **Install**: in the devices module, tap this device's node, then "Install" on the agent page; the node opens a temporary terminal on that device and runs the agent's official install command.
- **Login**: tap "Login" on the same page; the node opens a temporary terminal and runs the agent's own login flow.
- Login links and device codes are made into buttons that can be copied; credentials stay on that device, and the hub records only state.
- **Temporary terminal**: goes through the ordinary terminal channel but is excluded from the session list and archive; it closes automatically after install or login, and the node probes again; login hints are pushed only to the initiating client connection, and hints that appeared when the terminal started are pushed after the creation receipt has been sent.
- **Commands as data**: each agent's install, login and status commands are written in the agent data table shipped with the version (the same kind of data as the CLI alias table). Code does not branch on agent name (see [conventions.md](conventions.md)).
- **Why subscription credentials do not pass through the hub**:
  - agent vendors' terms forbid third parties from collecting, storing or relaying subscription credentials (Claude Code's compliance notes are explicit);
  - subscription login is one per device anyway, and keeping it on the device is simplest.

## 3. Registering providers and models

A provider belongs to one agent and can be used by every device in the domain. Register a provider with a name and its native configuration, then register each model it can run. Valid provider names are unique within an agent. `--service` for `cove create` and `cove resume` accepts a provider ID or full name, and the gateway resolves it to an ID before handing it to session operations.

| agent | Provider configuration | The model's "Other" |
|---|---|---|
| Claude Code | Anthropic Messages endpoint and authentication environment variables, one `KEY=VALUE` per line, supporting `export`, quotes and whole-line comments. Use `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` to specify the auth header | Native env lines, such as `CLAUDE_CODE_AUTO_COMPACT_WINDOW=786432` |
| Codex | A piece of native config.toml containing a `[model_providers.<id>]`. Accepts a Responses endpoint. May paste `experimental_bearer_token`, or use `env_key` plus a separate key | Model-level TOML entries, such as `model_verbosity = "low"` |
| agy | Uses the device's subscription login | — |

Each model registers the raw model ID (namespaces such as `team/model` allowed), a positive integer context window, an optional list of levels, the default level, whether it supports multimodal input, and optional native settings. With levels, one is chosen as the default; without levels, use an empty list and `null`. On save, validation is done against the agent's native levels. Claude Code accepts `low`, `medium`, `high`, `xhigh`, `max`, and Codex also accepts `none`, `minimal`, `ultra`. A model name (`ModelName`) starts with an ASCII letter or digit and thereafter accepts only ASCII letters, digits and `._/:@[]-`. Within one provider, snapshot dates, `-latest` and `[1m]` are deduplicated as the same actual model; the same name is allowed across providers. The hub and the desktop share the environment variable, secret and TOML field validation rules in `ops/model-config.ts`. On save endpoints are normalized, removing paths the CLI appends itself. Parse failures return only fixed errors.

`backend/scripts/swift-ops.ts` generates the iPhone's registration rules from `ops/`. `ProviderForms` lists, in selector order, the agents that support third-party providers, giving display name, configuration format and available levels. `RegistrationRules` provides model name validation, alias deduplication and the context window limit. On the iPhone, the hub parses environment variables and TOML on save.

`PROVIDER_EXAMPLES` exported from `ops/` (`ProviderExamples` in Swift) is shared by both clients' forms, command-line help and the CLI skill. The DeepSeek example gives both Messages and Responses connections; when filling the form, replace the example key with the user's own. [Claude Code integration](https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/claude_code/), [Codex integration](https://api-docs.deepseek.com/quick_start/agent_integrations/codex/)

## 4. Key storage

- **Encrypted on the hub**:
  - the master key lives in the hub data directory (`master.key`), randomly generated on first startup, permission 600, and protects third-party keys. The request ledger of service registration uses a separately derived key to compute fingerprints, leaving no ordinary hash that could be used to guess keys offline.
  - each key is encrypted separately with the master key and stored in Postgres. The algorithm is AES-256-GCM (the platform crypto library, no added dependency), with a random nonce per encryption and the service id as associated data; so ciphertext moved to another service's row cannot be decrypted.
- **Not readable back**: no read interface (app, command line, extension, export) returns keys; at most the last 4 characters are shown (short keys show no suffix); replacing a key means refilling it entirely.
- **Handed down only at use**:
  - before starting an agent, the node asks the hub for this launch's parameters over the node connection.
  - the hub first checks two things: the in-flight launch belongs to this authenticated node and this session; and the service still exists. Keys and configuration are sent only after the check passes.
  - the node keeps no keys: it discards them once launch parameters are assembled, and only the 0600 file used by this launch (section 5) lands on disk, deleted when the session ends.
  - 0600 keeps other system users from reading the file. The agent and node use the same system account, so the agent can read the launch file, and subprocesses started by Claude Code may also inherit keys from the environment.
- **Moving and backup**:
  - moving the whole data directory to another device brings the master key along, so keys need not be re-entered.
  - the master key in a backup is packed together with other keys into a key bundle encrypted with the recovery key; a backup alone without the recovery key cannot decrypt keys. If the recovery key is lost and only the backup remains, services survive but keys must be re-entered (see [storage.md](storage.md#recovery-keys)).
- **Not in arguments, not in logs**:
  - keys never go into command-line arguments (argv) or logs.
  - keys never go into ABP's `session/create`, `LaunchSpec` or `ext`, so they never reach hosted storage.
  - logs record only the service id and environment variable names.
- **Why on the hub**:
  - configured once and usable by every device in the domain, selectable on phones too.
  - the cost is that the hub becomes where all keys gather, so read interfaces give only the last 4 characters.
  - two alternatives were given up: a separate copy per device (each would have to be entered once); encrypting separately for each node's public key (every added device would require re-encryption).

## 5. How launch is assembled

The hub assembles this launch's parameters per the agent table's registration format and launch capabilities. The node verifies the session the launch belongs to, merges adapter parameters and writes temporary files. Subscriptions reuse the device's own login and configuration.

- **Claude Code** loads the merged native settings with `--settings <path>`. File permission 0600. The selected auth variable keeps its value, and the other auth variable is emptied. The launch wrapper clears inherited `ANTHROPIC_*` and model-related `CLAUDE_CODE_*`, keeping other user switches and hooks. Cove does not set `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` automatically, so that Claude Code does not force the selected permission mode to `default`.
- The current model is written to `ANTHROPIC_MODEL` and `--model`, and the selected level to `CLAUDE_CODE_EFFORT_LEVEL`. Unconfigured small models, the Opus/Fable/Sonnet/Haiku default models and subagents all use the current model. When the context exceeds 200,000, `CLAUDE_CODE_MAX_CONTEXT_TOKENS` is set, and the auto-compaction window defaults to 75% of the registered value, overridable in native options. Optional switches for refusal fallback, ToolSearch and Artifacts are in the shared examples.
- **Codex** terminal launches (including resume and fork) have the adapter add `-c check_for_update_on_startup=false` and `-c model_reasoning_summary=detailed`. When the model provides no summary, empty reasoning is still reported. Third-party services launch with `-m`, `-c model_provider=…`, `-c model_providers.<id>.<field>=…` and the chosen `model_reasoning_effort`. The node writes a 0600 `*.models.json` of all valid models registered for that provider and passes it with `-c model_catalog_json=…`. Codex's native model menu takes raw names, windows, levels and input capabilities from it.
- Codex credentials are injected through the variable named by `env_key`. The terminal manager launches `cove exec --env-file <path> -- <program> …`. The wrapper clears inherited `OPENAI_API_KEY`, `OPENAI_BASE_URL` and same-named credentials from the final process environment, then sets this launch's key from the 0600 file. Codex's shell environment excludes this variable.
- All three temporary files live under the node's private `launch/`. Launch failure, session exit and node restart cleanup handle leftovers too. argv, ABP parameters, terminal manager records and logs carry only paths, models or variable names.

## 6. What the session records, and switching mid-way

- **Service, model and permission mode**:
  - **Service**: the gateway writes `ext._cove.service` (provider id); without this item it is a subscription. The client hands the chosen service to the hub, and the gateway writes it only after verifying the service still exists; `_cove` supplied by the client still does not count (see [operations.md](operations.md#1-hub-gateway-every-request-passes-through-here)).
  - **Model**: with a subscription, it goes in `config` per ABP, with values from the options reported by `bridge.lifecycle@1`. A third-party service's model is not among these options; the raw model name and level are recorded in `ext._cove.model` and `ext._cove.effort`, and the node assembles them into launch parameters.
  - **The permission mode** is recorded in `Session.config`. Switching service, restarting with a different model under the same provider, and falling back to the original service after failure all keep the session's current mode. The values for archived resume and fork are in [Sessions and terminals](sessions.md).
  - Without a service, the subscription is used; sessions opened by scheduled tasks record the service and model too.
- The hub saves the stable provider and model registration ids and the selected level. Fork and archived resume inherit the choice, taking the new name after a rename. If the original registration was deleted, the resume pre-check asks for a new choice. Both the desktop and the iPhone list the device's subscription and still-available providers under "Restore to". When the subscription menu is empty, the device's ABP launch options are still listed; when the subscription is not logged in, the subscription is not listed, and there is no "default" item. Restore is enabled only after choosing, and `session/resume` passes `service` and the explicitly chosen `config.model` and `config.effort`.
- **Switching model within the same service**:
  - with a subscription, switch directly via ABP's `session/set_config`.
  - with Claude Code on a third-party service it requires a restart: a running session does not re-read the `--settings` file (measured on 2.1.336: changing `env` and `ANTHROPIC_MODEL` in the file while the session was running left the environment variables and model unchanged for subsequent turns). So, like switching service, it restarts and resumes with the new configuration when the next message is sent, and on failure falls back per the service-switch rules.
  - measured within a Codex CLI 0.174.0 subscription: both `codex exec resume` and interactive `codex resume` reconnect to the same session id and can retrieve a test marker from the original conversation. Non-interactive resume switching from `gpt-6.2-sol` to `gpt-6-luna` and back also worked; both times it warned the models differed, but resume succeeded. This only validates the native resume path, not ABP's mid-run model switch or cross-service switching.
- **Switching service**: all agents use the same rule.
  - **When it takes effect**. After switching service in the menu, it takes effect when the next message is sent. Both the desktop and the iPhone echo the selected model via `pending_switch`, and keep a read-only draft when sending. Even if the session list has not cleared this choice yet, subsequent messages no longer lock the draft or show the same switch. On `service_switch_failed`, the initiator restores how text and images were being sent.
  - **Receipt in history**. On a successful switch, the input and the user message carry `ext._cove.service_switch`. On failure the message does not enter ABP. The hub keeps a [switch receipt](#switch-receipt) for both outcomes, recording the model name and level at the time; later renames or deletions do not change history.
  - **How it switches**:
    1. the node first lets the agent exit normally, without marking archived; the hub waits for the actual exit, not just the close receipt.
    2. it resumes the original conversation with the new service's parameters: Claude uses `--resume`, Codex uses `codex resume`, corresponding to ABP's `session/resume`, carrying the new `ext._cove.service`;
    3. then the original client connection sends this message; exits during a switch are not marked archived, and list push resumes after success or after falling back to the original service.
  - **Unsuccessful switch** (cannot start, or cannot resume):
    - report the error in place, stating which service and why;
    - fall back to the original service and model and resume again;
    - the message that triggered the switch is not sent and returns to the composer;
    - no fallbacks such as creating a new session.
  - agy has only the subscription, so switching service does not apply.
- **Cross-service resume must be measured**: whether resuming the original conversation works after switching between services (such as Claude subscription and DeepSeek swapped, Codex subscription and OpenAI API key swapped) must be measured before M1 (see [roadmap](../roadmap.md#open-questions)).

### Switch receipt

```ts
ServiceSwitchReceipt = {
  id, at, input_id,                          // receipt id, switch-result time, ABP input_id of the triggering message
  target: { service: provider_id | null, model?, effort? },
  outcome: "switched" | "failed",           // switch outcome; input delivery status is read from ABP receipts separately
  reason?: ServiceSwitchReason,             // on failure, same as data.reason of service_switch_failed
  restored?: { service: provider_id | null, model?, effort? },  // the choice confirmed still in use after failure
}
```

When opening a session, reconnecting, or seeing `pending_switch` on `sessions` cleared, read [`_cove/session/switch_history`](api.md#15-fields-the-gateway-writes-into-ext_cove). Merge input receipts and history entries by the receipt `id`, and show a success line once above the corresponding message by this session's `body.input_id`. Failure records are ordered only by `at`, and no time is shown on the card. The fallback model can be marked only when `restored` is received. Switch history does not include message bodies. Replaying the same `input_id` reuses the original switch result and does not consume the later-chosen model. Re-initiating after failure uses a new `input_id`. The sender first restores the draft from the error reply, then replaces the temporary hint with the same input's failure receipt once history arrives. The success line uses the receipt's time; the start time of the turn the message belongs to is not used for matching.

## 7. Operations and CLI

- `provider/list` can filter by agent and returns sanitized configuration and a displayable key suffix. `model/list` can filter by provider and returns full model registrations. Both support pagination. Both the desktop and the iPhone subscribe to `services` from `provider/list`'s first-page cursor, and changes to models within a group also push the provider, refreshing the model list even when the version number is unchanged. Edits use the version from when the form was opened, and failures only show the error name. After a version conflict, the iPhone must reopen the form to save or delete. Before deleting a provider, the exact count is shown only when the current version's model list has been fully read. When the count is unknown, it still warns that models will be deleted along with it.
- `model/menu` reads one group by device and agent. Omitting `provider` reads the subscription models most recently probed by the node, paginated in the order given by the agent: for Claude Code, `opus`, `fable`, `sonnet`, `haiku`, then aliases configured in `settings.json`; for Codex, the order in its model cache; for agy, the order of `agy models`. The subscription group's `provider` and `name` are both `null`. Clients identify the subscription group by `provider === null` and show a localized title. With a provider specified, the group title is the registered name. Each item returns the raw model name, the level list, the default level and whether multimodal input is supported. Subscription models in the menu and composer preferentially show the `label` of the same-valued option in that device and agent's ABP launch configuration, falling back to the raw name. Third-party models always show the raw name. Selection and sending use the raw model name and level. The desktop and the iPhone read the groups concurrently, showing the subscription first, then providers in registration order. When the subscription login is logged out or expired, neither client lists the subscription group; those whose login state cannot be checked are still listed. When the node has not probed the subscription menu, the options reported by the agent are used. A new session has no "default": both clients take the model and level this client last chose for this agent, or the menu's first item and its default level if it is no longer in the menu; `session/create` always sends `config.model` and `config.effort`, and sends `service` too when a third-party one is chosen. When the menu is empty or reading fails, the new-session page shows no model pill, and creation passes no model, level or `service`. The last choice is matched by provider id (`null` for the subscription) and raw model name, and it is updated only when manually chosen in the menu. Temporarily switching to a device lacking that model or level does not overwrite the record. Models without levels pass only `config.model`.
- The app and the CLI can both use `provider/create|update|remove` and `model/create|update|remove`. This includes agents running the CLI in sessions. Updates carry a version, and creations carry an idempotent request number. Deleting a provider immediately erases its encrypted credentials on the hub and hides its models. Deleting one model removes it from the menu. Resuming with either removed selection returns `service_removed`. The task-usage guard on provider deletion comes with M4.
- The CLI is `cove provider add|ls|edit|rm` and `cove model add|ls|edit|rm`. Sensitive configuration is read from standard input with `--env -`, `--toml -` or `--api-key -`. Full fields are in [API](api.md#36-providers-and-models-m6).
- `agent/install` and `agent/login` open a temporary terminal on the specified device. The node claims launch parameters over the authenticated node connection.
