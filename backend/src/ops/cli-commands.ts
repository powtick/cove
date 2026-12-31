import type { GuideError } from "./cli-errors.js";
import { PLUGIN_COMMANDS } from "./cli-plugin.js";
import { TASK_COMMANDS } from "./cli-task.js";
import { TOPIC_COMMANDS } from "./cli-topic.js";
import { DOMAIN_OPS } from "./domain.js";
import { PROVIDER_OPS } from "./provider.js";
import { PROVIDER_EXAMPLES as ex } from "./provider-examples.js";
import { WORKTREE_LOOKUP_ERRORS, WORKTREE_OPS } from "./worktree.js";

export interface CommandGuide {
  readonly usage: string;
  readonly summary: string;
  readonly output: string;
  readonly errors: readonly GuideError[];
  readonly diagnostic?: string;
  /** Sets up or runs Cove itself. The skill only names it, and `cove help` has the rest. */
  readonly setup?: true;
}

export const PROVIDER_FLOW = [
  `cove provider add --name '${ex.name}' --agent ${ex.agent} --env - <<'ENV'`,
  ex.env,
  "ENV",
  `cove provider add --name '${ex.name}' --agent codex --toml - <<'TOML'`,
  ex.toml,
  "TOML",
  `cove model add --provider "$provider" --name ${ex.model.name} --context-window ${ex.model.context_window} --efforts ${ex.model.efforts.join(",")} --default-effort ${ex.model.default_effort} --image-input ${ex.model.image_input}`,
  `# Optional --other for Claude Code: '${ex.env_other}' or for Codex: '${ex.toml_other}'`,
] as const;

export const PEER_FLOW: readonly string[] = [
  'peer="review-$$"',
  'cove create "Read the README in the current directory and summarize what the project is for." --name "$peer"',
  'cove send "$peer" "Please write the summary as one sentence." --wait',
  'cove read "$peer"',
];

/** How an agent starts another in a new worktree, word for word as in agent-comms.md. */
export const AGENT_FLOW: readonly string[] = [
  "cove repo branches --limit 5",
  "cove worktree create --name fix-login --new-branch fix-login",
  'cove create "Fix the redirect after login" --worktree fix-login --name login',
  "cove wait login",
];

/** The same in one step: the worktree is made by the `session/create` that starts the agent. */
export const AGENT_FLOW_ONE_STEP = 'cove create "Fix the redirect after login" --new-worktree --worktree login-review --new-branch login-review --name review-login';

const UPDATE_ROUND_OUTPUT = "Round state, node counts (total, done, failed) and hub status when the round includes the hub.";
export const RESUME_USAGE = "cove resume <session> [prompt] [--location main|new_branch] [--service provider|none] [--model model] [--effort level] [--mode mode]";
export const RENAME_USAGE = "cove rename <session> <title> [--request-id <id>]";

export const HUB_ADMIN_COMMANDS: readonly CommandGuide[] = [
  {
    usage: "cove hub apns import --file <path> [--data <dir>]",
    summary: "Validate the signing key and replace the local hub's APNs key file.",
    output: "Import status.",
    errors: [],
    diagnostic: "Check the signing key and write access to the hub data directory.",
  },
  {
    usage: "cove hub release-token [--data <dir>] [--json]",
    summary: "Replace the local hub's GitHub release token from stdin and start a fresh release check.",
    output: "The check result, without the token. The saved token remains in place if the check fails.",
    errors: ["invalid_params", "host_unreachable", "release_check_failed"],
  },
  {
    usage: "cove hub upgrade [--bundle <version-directory>] [--stage-only] [--data <dir>] [--json]",
    summary:
      "Use the local hub's available release or import a signed --bundle. An upgrade restarts services on older versions, first the hub and then online nodes. If the release matches the running hub version, no round starts, even for older nodes. --stage-only requires --bundle and only verifies and caches the release.",
    output: "Release version and, if a round starts, its state. With --json, the round also includes node counts and hub status when targeted.",
    errors: ["invalid_params", "host_unreachable", "setup_not_done", ...DOMAIN_OPS["update/start"].errors],
  },
  {
    usage: "cove hub status [--data <dir>] [--json]",
    summary: "Check the local hub's initialization and identity before setup or pairing.",
    output: "Hub identity, address and setup state.",
    errors: ["host_unreachable"],
  },
  {
    usage: "cove hub setup [--data <dir>] [--domain <name>] [--recovery random|passphrase] [--passphrase-env <VAR>] [--join-local] [--node-dir <dir>] [--json]",
    summary: "Initialize the domain and its recovery key. --join-local also enrolls this device's node on a direct install.",
    output: "Domain, pairing and enrollment details. A newly generated random recovery key is shown once.",
    errors: ["host_unreachable", "invalid_params"],
  },
  {
    usage: "cove hub pair [--data <dir>] [--json]",
    summary: "Issue a one-time link that lets another App join the domain.",
    output: "Expiring pairing link and, on interactive terminals, a QR code.",
    errors: ["setup_not_done", "host_unreachable"],
  },
];

export const CLI_SUBCOMMANDS: readonly CommandGuide[] = [
  {
    usage:
      'cove create "task" [--event plugin:id]... [--agent claude|codex|agy] [--on device] [--cwd dir] [--worktree name] [--new-worktree [--branch existing | --new-branch new] [--base ref]] [--name name] [--title title] [--mode mode] [--service provider] [--model model] [--effort level] [--report on|off] [--wait]',
    summary:
      "Start a session on the selected device and send it the task. In a session, --report defaults to on. Cove sends a letter on completion, failure or a pause for input. Each report starts another turn and consumes usage. A result collected by wait is acknowledged automatically. Use --name for the address and --title for a display title that agent titles cannot replace. The agent defaults to the calling session's agent. Without a session ID, supply --agent. --on selects a node. In a topic home, pass --cwd to choose a project or --cwd . to use that home. Use --worktree to select a checkout by name or ID. With --new-worktree, --worktree instead names the checkout to create before launch. Use --branch for an existing local or remote branch, or --new-branch for a new branch from --base. Use --service to select a provider by ID or exact name. Without it, Cove uses the agent's own login on the target device and never inherits the caller's service. If cove device get shows login required or expired, pass --service. --model and --effort select a model and its reasoning level. --terminal requests a plain terminal.",
    output: "Session ID and first-input receipt. --wait adds the first turn's state and any text it produced.",
    errors: ["invalid_params", "agent_unavailable", "name_taken", ...WORKTREE_LOOKUP_ERRORS, "worktree_created_session_failed"],
  },
  {
    usage: "cove ls [--all] [--by <session>|me]",
    summary: "Find a target session or check work you delegated. --all includes archived sessions, --by filters by creator, --query searches, and --device filters by host.",
    output: "Page of session summaries with IDs, names and state.",
    errors: ["invalid_params", "host_unreachable"],
  },
  {
    usage: "cove events [session]...",
    summary: "Follow changes to all sessions or the named peers. Stop with Ctrl+C.",
    output: "One JSON object per line with a cursor. A reset means the cursor expired.",
    errors: ["host_unreachable"],
  },
  {
    usage: "cove get [session]",
    summary: "Inspect a session. Omit its ID or name inside the current session.",
    output: "Session, pending letters and current cards with occurrence IDs.",
    errors: ["not_found"],
  },
  {
    usage: RENAME_USAGE,
    summary: "Set the display title of any session, including an archived one. The session ID and --name stay the same. Agent titles cannot replace this title.",
    output: "Empty object on success.",
    errors: ["not_found", "conflict", "invalid_params", "capability_missing", "result_unknown"],
  },
  {
    usage: "cove keys <session> <key>... [--request-id <id>]",
    summary: "Send text or keys directly to the session's terminal, where enter can submit a command and ctrl+c can interrupt it.",
    output: "Terminal write acknowledgement.",
    errors: ["no_terminal", "conflict", "result_unknown"],
  },
  {
    usage: "cove read <session> [--turns N] [--screen]",
    summary: "Read recent turns after a send or wait. --screen also asks the online node for its visible terminal.",
    output: "The latest reply by default on a terminal, in a pipe and with --json. Use --turns 1 for the whole newest turn, including user input and all replies. --screen adds screen lines.",
    errors: ["not_found", "no_terminal", "host_unreachable"],
  },
  {
    usage: 'cove send (<session>|--topic name-or-id) "message" [--event plugin:id]... [--file path]... [--now] [--report on|off] [--wait] [--request-id <id>]',
    summary:
      "Queue on the receiving agent when busy. --report defaults to the setting you chose when creating this session, or off for other sessions. Override it for this letter only. A terminal without a calling session never receives reports. JSON includes report. --now steers immediately or sends normally when idle. --wait follows the turn that receives this letter. Repeat --file to attach local files in order.",
    output: "Letter ID and state, queue_reason if queued, now_refused if steering was blocked. Waiting reports the receiving turn and its reply, cancellation or return.",
    errors: ["archived", "input_draft", "result_unknown"],
  },
  {
    usage: "cove send --cancel <letter>",
    summary: "Withdraw this letter only if it can be recalled individually. A grouped queue or a newer letter can prevent this.",
    output: "Cancellation acknowledgement for that input.",
    errors: ["not_found", "input_not_editable"],
  },
  {
    usage: "cove wait <session>... [--any] [--timeout seconds]",
    summary: "Wait for ongoing turns. --any returns after the first settles, --timeout bounds the wait.",
    output: "Per-session outcomes with text from the turn that just settled. A tool-only turn has no reply. A timeout indicates work is still running.",
    errors: ["not_found", "host_unreachable"],
  },
  {
    usage: 'cove agent send <session> <agent-id> "message" [--request-id <id>]',
    summary: "Send text to a sub-agent by its ID in cove get.",
    output: "Delivery state, queued or delivered.",
    errors: ["archived", "unknown_subagent", "invalid_target", "not_idle", "capability_missing"],
  },
  {
    usage: "cove bg stop <session> (<task-id>|--all) [--request-id <id>]",
    summary: "Stop a single background item. --all stops all background shell commands.",
    output: "Stop acknowledgement.",
    errors: ["archived", "unknown_task", "task_not_stoppable", "invalid_target", "capability_missing"],
  },
  {
    usage: "cove bg output <session> <task-id> [--limit N] [--after cursor]",
    summary: "Read the hosted output tail for a background task.",
    output: "Page of lines, newest first, with the cursor for older lines.",
    errors: ["unknown_task", "invalid_params"],
  },
  {
    usage: "cove bg events <session> <monitor-id> [--limit N] [--after cursor]",
    summary: "Read the recent events of one monitor.",
    output: "Page of events, newest first, with the cursor for older events.",
    errors: ["unknown_task", "invalid_params"],
  },
  {
    usage: "cove interrupt <session>",
    summary: "Stop the current turn when the agent should yield. The session stays open.",
    output: "Interrupt acknowledgement and any messages returned by the agent.",
    errors: ["archived", "unsupported"],
  },
  {
    usage: "cove close <session>...",
    summary: "Terminate the selected sessions and archive them on exit. --detach releases the bridge and keeps the terminal when supported.",
    output: "One acknowledgement or error per session. After closing, wait for the session to appear as archived in cove ls --all before resuming.",
    errors: ["not_found", "host_unreachable"],
  },
  {
    usage: RESUME_USAGE,
    summary:
      "Reopen an archived session with its saved selection and send the optional prompt. Use --service with a provider ID or exact name for the archived agent, or use --service none to return to the subscription.",
    output: "Resumed session and optional first-input receipt.",
    errors: ["already_live", "agent_unavailable", "not_resumable", "location_required", "service_removed"],
  },
  {
    usage: "cove answer <session> <interaction>:<occurrence> [option...] [--text text]... [--reason text] [--persist]",
    summary:
      "Submit a response to the open card. The first accepted answer resolves it, and --persist allows a lasting permission grant. Copy the request from get or wait. Supply option IDs in question order and repeat --text for free-text fields. Use --occurrence to pass a raw ID and version separately.",
    output: "Response acknowledgement for that occurrence.",
    errors: ["stale_request", "already_resolved", "forbidden"],
  },
  {
    usage: "cove worktree ls [--device <id>] [--limit N] [--after cursor]",
    summary: "Find a named checkout and see which project, branch and directory it belongs to.",
    output: "Projects in device order, then in their saved project order. JSON pages group worktrees by workspace.",
    errors: ["not_found", "invalid_params"],
  },
  {
    usage: "cove worktree create [--name name] [--branch existing | --new-branch new] [--base ref] [--cwd dir] [--on device] [--request-id <id>]",
    summary:
      "Create a checkout in the repository containing the current directory or --cwd. Pass --name or let the hub choose a name for this request ID. Use --branch for an existing local or remote branch. A new branch defaults to the worktree name and accepts --base.",
    output: "New worktree with its ID, name, branch and path.",
    errors: ["file_exists", "branch_exists", "branch_checked_out", "not_a_repo", "git_failed"],
  },
  {
    usage: "cove worktree rm <name-or-id> [--cwd dir] [--on device] [--force]",
    summary:
      "Remove a linked checkout by name in the current repository or by ID from anywhere. Use --cwd to select the repository. An explicit --on must match the device. If names collide, copy the worktree ID from cove worktree ls --json. --force discards uncommitted changes.",
    output: "Removal acknowledgement. The branch remains.",
    errors: WORKTREE_OPS["worktree/remove"].errors,
  },
  {
    usage: "cove repo branches [--query text] [--cwd dir] [--on device] [--limit N] [--after cursor]",
    summary: "Find local and remote branches in the repository containing the current directory or --cwd. Filter branch names with --query.",
    output: "A page of branches with their remote and the worktree that has each branch checked out, when present.",
    errors: ["not_a_repo", "not_found", "host_unreachable"],
  },
  {
    usage: "cove repo move <workspace> [--before <workspace>]",
    summary: "Move a project before another on the same device. Omit --before to put it last.",
    output: "Reorder acknowledgement. The first project is the default on that device.",
    errors: ["not_found", "host_unreachable"],
    setup: true,
  },
  {
    usage: "cove repo remove <workspace>",
    summary: "Remove a project from this device's list after closing its sessions. Find its workspace ID with cove worktree ls.",
    output: "Removal acknowledgement. Files, worktrees and archived sessions remain available.",
    errors: ["repo_has_sessions", "not_found", "host_unreachable"],
  },
  {
    usage: "cove repo add --device <id> <path>",
    summary: "Register an existing directory as a workspace for future sessions.",
    output: "Workspace record for the directory.",
    errors: ["path_denied", "host_unreachable"],
  },
  ...TASK_COMMANDS,
  ...TOPIC_COMMANDS,
  {
    usage: "cove device ls [--limit N] [--after cursor]",
    summary: "Check which devices are online before targeting work.",
    output: "Page of devices with node and connection state.",
    errors: ["host_unreachable", "invalid_params"],
  },
  {
    usage: "cove device get <device>",
    summary: "Inspect one device's hardware, agents and last reported managed hook and skill states.",
    output: "Device object, including node.agent_files when reported.",
    errors: ["not_found"],
  },
  { usage: "cove provider ls [--agent ID] [--limit N] [--after cursor]", summary: "List registered providers.", output: "Provider page.", errors: ["invalid_params"] },
  {
    usage: "cove provider add --name NAME --agent ID (--env TEXT|- or --toml TEXT|- [--api-key KEY|-])",
    summary:
      "Register a provider for the domain and store its credentials encrypted on the hub. Claude Code reads credentials from --env. Codex accepts --api-key for the env_key in its TOML. Use - to read the configuration or key from stdin.",
    output: "Public provider.",
    errors: ["invalid_params", ...PROVIDER_OPS["provider/create"].errors],
    setup: true,
  },
  {
    usage: "cove provider edit ID --version N [--name NAME] [--env TEXT|- or --toml TEXT|-] [--api-key KEY|-]",
    summary:
      "Change the provider settings used by future launches across the domain. Omit credentials to keep them. Update Claude Code credentials in --env. For Codex, paste the TOML or update its env_key with --api-key.",
    output: "Public provider.",
    errors: ["invalid_params", "not_found", "conflict", ...PROVIDER_OPS["provider/update"].errors],
    setup: true,
  },
  {
    usage: "cove provider rm ID",
    summary: "Removing a provider immediately erases its encrypted credentials from the hub, hides its models and makes resumes using it fail with service_removed.",
    output: "Empty result.",
    errors: ["invalid_params", "not_found"],
    setup: true,
  },
  {
    usage: "cove model ls [--provider ID] [--limit N] [--after cursor]",
    summary: "List model IDs, context windows, effort levels and image input.",
    output: "Model page.",
    errors: ["invalid_params"],
  },
  {
    usage: "cove model add --provider ID --name MODEL --context-window N [--efforts low,high --default-effort high] [--image-input true|false] [--other TEXT]",
    summary: "Add a model to the provider's menu for launches across the domain.",
    output: "Registered model.",
    errors: ["invalid_params", "not_found", ...PROVIDER_OPS["model/create"].errors],
    setup: true,
  },
  {
    usage: "cove model edit ID --version N [--name MODEL] [--context-window N] [--efforts LIST] [--default-effort LEVEL] [--image-input true|false] [--other TEXT]",
    summary: "Change the model settings used by future launches. Pass empty efforts and default effort to clear both.",
    output: "Updated model.",
    errors: ["invalid_params", "not_found", "conflict", ...PROVIDER_OPS["model/update"].errors],
    setup: true,
  },
  {
    usage: "cove model rm ID",
    summary: "Removing a model invalidates saved launch selections that reference it, so resumes using it fail with service_removed.",
    output: "Empty result.",
    errors: ["invalid_params", "not_found"],
    setup: true,
  },
  { usage: "cove domain get", summary: "Inspect current settings, backups and upgrade progress.", output: "Domain object and watch cursor.", errors: ["host_unreachable"] },
  { usage: "cove domain rename <name>", summary: "Change the domain name shown on every device and in every paired App.", output: "Updated domain.", errors: ["invalid_params"], setup: true },
  {
    usage: "cove backup run [--request-id id]",
    summary: "Start a background backup that occupies the hub's only backup slot until it finishes. Check progress with cove domain get.",
    output: "Accepted backup run.",
    errors: DOMAIN_OPS["backup/run"].errors,
    setup: true,
  },
  {
    usage: "cove hub upgrade <version> [--request-id id]",
    summary:
      "Start an upgrade to the advertised version. Services on older versions restart as they update, first the hub and then online nodes. Also spelled cove update start or cove update upgrade.",
    output: UPDATE_ROUND_OUTPUT,
    errors: DOMAIN_OPS["update/start"].errors,
    setup: true,
  },
  {
    usage: "cove update retry [--request-id id]",
    summary: "Start a new round that updates and restarts only the hub and online nodes still below the target version.",
    output: UPDATE_ROUND_OUTPUT,
    errors: DOMAIN_OPS["update/retry"].errors,
    setup: true,
  },
  {
    usage: "cove request get <request-id>",
    summary: "Check a prior write after a lost acknowledgement. Use the original ID before deciding to retry.",
    output: "Request state and stored outcome when available.",
    errors: ["not_found", "request_in_progress", "result_unknown"],
  },
  {
    usage: "cove audit [--session id] [--target id] [--limit N] [--after cursor]",
    summary: "Trace who performed a write. --session filters by the affected session.",
    output: "Page of audit entries. Use cove audit --json to see the full actor field, including session, device, client or task IDs.",
    errors: ["invalid_params"],
  },
  {
    usage: "cove doctor [--node-dir dir] [--device id] [--fix]",
    summary: "Check the hub and the selected node, defaulting to this device. --fix rewrites managed hooks and skills as needed and can restart idle hc on macOS if its login session is wrong.",
    output: "Check rows with scope, name, ok and reason, including conflicts and pending Codex review.",
    errors: ["not_found", "host_unreachable"],
  },
  {
    usage: "cove call <op> [json-params]",
    summary: "Invoke a CLI-callable operation directly when no shorthand exists. Pass a single quoted JSON object. cove help call lists the operations and their fields.",
    output: "JSON result of the operation.",
    errors: ["invalid_params", "forbidden", "method_not_found"],
  },
  {
    usage: "cove node status [--node-dir dir]",
    summary: "Inspect local enrollment and pending work when the node socket is missing.",
    output: "Local JSON with joined, device_id when enrolled, terminals and outbox_pending_bytes.",
    errors: [],
    diagnostic: "If joined is false, complete node enrollment. If the socket is missing, check the service manager.",
  },
  {
    usage: "cove node join --token-stdin --hub host:port --fp fingerprint [--node-dir dir]",
    summary: "Enroll this node in the domain and store its credentials locally. Use the printed address, TLS fingerprint and one-time token on stdin. COVE_JOIN_TOKEN also works.",
    output: "Enrollment status or a diagnostic on stderr.",
    errors: ["token_used", "token_expired", "invalid_credentials"],
    setup: true,
  },
  {
    usage: "cove node run [--node-dir dir] [--home dir] [--hub-data-dir dir] [--worktrees-dir dir]",
    summary: "Start the node service, update managed hooks and skills, reconnect terminals and open the local endpoints.",
    output: "Long-running process with JSON log lines. Missing hc registration or an inaccessible hc pipe is reported in the logs and in cove doctor.",
    errors: ["invalid_params", "host_unreachable", "hc_service_not_registered"],
    setup: true,
  },
  {
    usage: "cove node service install [--node-dir dir] [--no-start]",
    summary:
      "Install managed hooks and skills and register the node and hc with launchd on macOS or the node with systemd on Linux. --node-dir overrides COVE_NODE_DIR. --no-start writes files without starting services.",
    output: "Installer output and per-agent file status rows.",
    errors: ["invalid_params"],
    setup: true,
  },
  {
    usage: "cove node service uninstall [--node-dir dir]",
    summary: "Stop and unregister Cove services and remove managed hooks and skills, keeping node data and other hc installations. --node-dir overrides COVE_NODE_DIR.",
    output: "Uninstaller output and per-agent file status rows.",
    errors: ["invalid_params"],
    setup: true,
  },
  {
    usage: "cove node agent-files install|uninstall [--home dir] [--bin path]",
    summary: "Install or remove Cove's managed hooks and skills in the selected home directory.",
    output: "JSON rows with agent, kind, state and optional reason. Conflicting files and invalid JSON stay unchanged.",
    errors: ["invalid_params"],
    setup: true,
  },
  {
    usage: "cove hook <agent>",
    summary: "Global hooks forward event JSON from stdin to the node for the current session or host terminal.",
    output: "Silent exit 0 for observations and errors. Only a successful decision writes a body.",
    errors: [],
    diagnostic: "Missing session and terminal IDs, an offline node or invalid input produce empty output. Check integrations with cove doctor.",
    setup: true,
  },
  {
    usage: "cove exec --env-file path -- program [args...]",
    summary: "The launch wrapper reads the protected environment file and replaces itself with the requested program.",
    output: "The program takes over the terminal. Launch errors are printed on stderr.",
    errors: [],
    diagnostic: "A missing env file or program prints a local launch diagnostic. Inspect node logs for this session.",
    setup: true,
  },
  {
    usage: "cove hub run [--data dir] [--listen addr] [--addr addr] [--database-url url]",
    summary: "Start the hub service and open its network endpoints and local admin socket.",
    output: "Long-running process with JSON log lines.",
    errors: ["invalid_params", "db_busy"],
    setup: true,
  },
  ...HUB_ADMIN_COMMANDS.map((cmd) => ({ ...cmd, setup: true as const })),
  {
    usage: "cove hub --help",
    summary: "Show daemon startup and local administration syntax when setting up a hub.",
    output: "Local usage text.",
    errors: [],
    diagnostic: "This local command works even when the hub is stopped.",
    setup: true,
  },
  {
    usage: "cove version",
    summary: "Show the installed binary version when comparing a node and hub. Also accepts --version.",
    output: "One version string.",
    errors: [],
    diagnostic: "If the shell cannot locate cove, use the installed absolute path.",
    setup: true,
  },
  {
    usage: "cove notices",
    summary: "Print the third-party notices included in this binary.",
    output: "License notices in Markdown.",
    errors: [],
    diagnostic: "This local command works without a running hub or node.",
    setup: true,
  },
  {
    usage: "cove --help",
    summary: "List every command with one sentence and what the commands have in common. cove help <command> prints everything about one command. Also accepts -h.",
    output: "Text reference on stdout.",
    errors: [],
    diagnostic: "This local reference works even when the node is stopped.",
    setup: true,
  },
  {
    usage: "cove --skill",
    summary: "Print the agent reference used for Cove's installed skill.",
    output: "Markdown with skill frontmatter and the commands most sessions need.",
    errors: [],
    diagnostic: "Use the installed absolute path if the shell cannot find cove.",
    setup: true,
  },
  ...PLUGIN_COMMANDS,
];
