// Values shared across the backend (hub, node, cli). Define each one here once and import it;
// do not repeat the number elsewhere. Values clients also need are exported with the `ops/` schemas.
// Values a domain setting can change are only the defaults here; the hub reads the setting at run time.

import type { TerminalDisplay } from "@agent-bridge/protocol";
import coveBinPath from "../../../deploy/cove-bin.txt" with { type: "text" };

/** Installed executable, relative to the selected user home. */
export const DEFAULT_COVE_BIN = coveBinPath.trim();
/** Environment key shared by node launchers, terminal children and the CLI. */
export const NODE_DIR_ENV = "COVE_NODE_DIR";

export const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MIB = 1024 * 1024;

/** Port of the client WebSocket (`/abp`). */
export const DEFAULT_PORT = 47600;
/** Normal HTTP idle timeout, restored after waiting for a release. */
export const HUB_IDLE_TIMEOUT_S = 10;
export const RELEASE_REPOSITORY = "powtick/cove";
export const RELEASE_API = "https://api.github.com";
export const RELEASE_INTERVAL_MS = 6 * HOUR_MS;
export const RELEASE_THROTTLE_MS = MINUTE_MS;
export const RELEASE_CACHE_KEEP = 3;
export const RELEASE_DOWNLOAD_MS = 5 * MINUTE_MS;
export const RELEASE_MAX_BYTES = 256 * MIB;
/** Each pinned release fetch in the node installer gets this many attempts per address. */
export const INSTALL_DOWNLOAD_ATTEMPTS = 3;
export const INSTALL_CONNECT_TIMEOUT_S = 5;
export const INSTALL_LOW_SPEED_BYTES_PER_SECOND = 1024;
export const INSTALL_LOW_SPEED_TIME_S = 30;
/** Bound the local command's wait, independently of the background downloads. */
export const RELEASE_CHECK_WAIT_MS = 10 * MINUTE_MS;
export const RELEASE_TOKEN_MAX_BYTES = 4096;
export const AGENT_CONFIG_BACKUPS = 3;
/** Time to allow a new terminal to reach its first prompt or show a recognized dialog. */
export const AGENT_STARTUP_TIMEOUT_MS = 10 * SECOND_MS;
export const HOOK_MAX_BODY_BYTES = 16 * MIB;

/** How long the node holds a hook for a person's decision before answering "no decision" (below the timeout). */
export const HOOK_HOLD_MAX_MS = 570 * SECOND_MS;

/** One-time device pairing codes and machine join codes stay valid this long. */
export const PAIRING_CODE_TTL_MS = 10 * MINUTE_MS;
export const JOIN_CODE_TTL_MS = 10 * MINUTE_MS;

/** Plain-file attachments: the size limit is a domain setting (`attachment_max_bytes`); images follow the agent's own limit. The count per message is fixed. */
export const DEFAULT_ATTACHMENT_MAX_BYTES = 500 * MIB;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
/** Phone photos are converted to JPEG with the long edge scaled down to this. */
export const PHOTO_MAX_LONG_EDGE_PX = 2048;
/** Uploaded files never sent with a message are deleted after this. */
export const UNSENT_UPLOAD_TTL_MS = 7 * DAY_MS;
/** An attachment's file name is at most this many characters. */
export const ATTACHMENT_NAME_MAX_CHARS = 255;

/** A domain's name is at most this wide: 8 Chinese characters or 16 letters. */
export const DOMAIN_NAME_MAX_WIDTH = 16;
/** A domain's logo, which clients send as a small square picture. */
export const DOMAIN_LOGO_MAX_BYTES = 512 * 1024;

/** Domain settings for automatic backups. */
export const DEFAULT_BACKUP_DAILY = true;
export const DEFAULT_BACKUP_KEEP_DAILY = 7;
export const DEFAULT_BACKUP_KEEP_WEEKLY = 4;
/** A backup taken before a migration goes after this long, or with this many upgrades of the hub since, whichever comes first. */
export const MIGRATION_BACKUP_KEEP_MS = 7 * DAY_MS;
export const MIGRATION_BACKUP_KEEP_UPGRADES = 3;
/** A recovery passphrase is at least this long; scrypt turns it into the key (N, r, p; storage.md “Recovery keys”). */
export const RECOVERY_PASSPHRASE_MIN_LENGTH = 16;
export const RECOVERY_SCRYPT = { n: 2 ** 17, r: 8, p: 1 } as const;
/** The daily backup runs at this hour, the hub device's local time. */
export const BACKUP_DAILY_LOCAL_HOUR = 3;

/** Scheduled tasks keep this many of their latest finished runs. */
export const TASK_EVENT_LIMIT = 30;
export const TASK_EVENT_WINDOW_MS = HOUR_MS;
export const TASK_RUNS_KEPT = 500;
/** Most runs of one scheduled task at the same time. */
export const TASK_RUNNING_MAX = 10;
/** Runs a task carries itself, for the strip in the list. */
export const TASK_RECENT_RUNS = 12;
/** The hub's clock standing still for longer than this means its machine slept: what was due meanwhile was missed. */
export const HUB_ASLEEP_AFTER_MS = MINUTE_MS;
/** After the hub starts or wakes, a run waits this long for its device to connect again, asking this often. */
export const TASK_DEVICE_GRACE_MS = 30 * SECOND_MS;
export const TASK_DEVICE_RETRY_MS = 2 * SECOND_MS;
/** A run whose launch gave no answer has failed when no session of it appeared by then. */
export const TASK_LAUNCH_LOST_MS = 2 * MINUTE_MS;
/** A run waits this long for the session it goes on in to finish closing, asking this often. */
export const TASK_SESSION_GRACE_MS = 30 * SECOND_MS;
export const TASK_SESSION_RETRY_MS = 2 * SECOND_MS;
/** A session that closes after its run waits this long, for the end of its record to arrive. */
export const TASK_CLOSE_AFTER_MS = 10 * SECOND_MS;
/** The answer of a run that ended well can still be written or completed for this long. */
export const TASK_ANSWER_LATE_MS = 10 * MINUTE_MS;

/** The schema check gives up on a table lock after this instead of blocking reads and writes. */
export const SCHEMA_LOCK_TIMEOUT_MS = 5 * SECOND_MS;
/** Beside a running hub the wait is shorter than `DB_LOCK_TIMEOUT_MS`: the hub's own statements queue behind it. */
export const SCHEMA_ONLINE_LOCK_TIMEOUT_MS = SECOND_MS;
export const SCHEMA_ONLINE_RETRY_MS = 5 * SECOND_MS;
/** A table that stays locked this long, without a backup running, ends the update. */
export const SCHEMA_ONLINE_BUSY_MS = 5 * MINUTE_MS;

/** `_cove` API version: one integer, raised only for removals, renames, type or meaning changes. The hub speaks one. */
export const COVE_API_VERSION = 2;
/**
 * Version range of the node ↔ hub control protocol (`/node`): raised when a frame or an `op_call`'s params or result
 * change in a way the other side cannot read. The hub keeps the version before while it can: a node that is let in is
 * updated over its connection and can retry, one that is turned away has a single try.
 */
export const NODE_PROTOCOL_MIN = 3;
export const NODE_PROTOCOL_MAX = 4;
/** The first version whose `session/prompt` can steer in one request (`when_busy: "steer"`). */
export const NODE_PROTOCOL_STEER = 4;

/** `_cove` lists: default and largest page. */
export const PAGE_DEFAULT_LIMIT = 50;
export const PAGE_MAX_LIMIT = 200;
/** A session a topic let go of whose device was out of reach is asked to close again after this long. */
export const TOPIC_CLOSE_RETRY_MS = MINUTE_MS;
/** A topic's name, as long as a session title is cut to. */
export const TOPIC_NAME_MAX_CHARS = 80;
/** Topic project list length and each trimmed note's length in UTF-16 code units. */
export const TOPIC_REPOS_MAX = 200;
export const TOPIC_REPO_NOTE_MAX_CHARS = 1024;
/** Allow a full home transfer or repository initialization before timing out a launch. */
export const TOPIC_LAUNCH_TIMEOUT_MS = HOUR_MS;
/** Retained task output and individual monitor texts, in UTF-16 code units. */
export const TASK_OUTPUT_MAX_CHARS = 64 * 1024;
export const MONITOR_EVENT_MAX_CHARS = 4096;
/** Maximum UTF-8 bytes a client reads back for one tool field (diff or output). */
export const ITEM_CONTENT_MAX_BYTES = 8 * MIB;
/** `session/read`: turns returned when the caller names none, and the most it may ask for. */
export const READ_TURNS_DEFAULT = 1;
export const READ_TURNS_MAX = 100;
/** `cove wait` and `--wait`: seconds before reporting the state reached, and how often the CLI asks again. */
export const CLI_WAIT_DEFAULT_TIMEOUT_S = 100;
export const CLI_WAIT_POLL_INTERVAL_MS = 500;
/** How long a waited-on session may be missing from the hub's list before it counts as not found (a new session's summary arrives after it starts). */
export const CLI_WAIT_MISSING_GRACE_MS = 5 * SECOND_MS;
/** Changes the hub keeps per topic for a reconnecting client to catch up; older ones answer `reset`. */
export const WATCH_REPLAY_MAX = 1000;

/** Resource bars: below the first threshold green, up to the second amber, from the second red (percent). */
export const RESOURCE_WARN_PERCENT = 70;
export const RESOURCE_CRITICAL_PERCENT = 90;
/** Nodes report resources this often, and this often while a client watches live. */
export const RESOURCES_INTERVAL_S = 60;
export const RESOURCES_LIVE_INTERVAL_S = 5;
/** Nodes probe their agents this often (and at start, after a setup terminal, before starting a session). */
export const AGENT_PROBE_INTERVAL_MS = 10 * MINUTE_MS;
export const AGENT_MODEL_PROBE_TIMEOUT_MS = 15_000;
/** Nodes ask the vendors for the newest agent versions this often, and again sooner after a failed lookup. */
export const AGENT_VERSION_INTERVAL_MS = 6 * HOUR_MS;
export const AGENT_VERSION_RETRY_MS = 30 * MINUTE_MS;
export const AGENT_VERSION_TIMEOUT_MS = 10 * SECOND_MS;
export const AGENT_VERSION_MAX_BYTES = MIB;
/** How long a package manager may take to name its global directory. */
export const AGENT_PREFIX_TIMEOUT_MS = 10 * SECOND_MS;
/** How many of its last lines are read from a finished terminal. */
export const TERMINAL_TAIL_LINES = 40;
export const AGENT_SETUP_TAIL_CHARS = 4000;

/** Reserve pool capacity for session records and the outbox even if a user path never responds. */
export const FS_MAX_IN_FLIGHT = 2;
export const FS_QUEUE_WAIT_MS = 10 * SECOND_MS;
export const FS_SLOW_MS = 5 * SECOND_MS;

/** File panel: larger files are read-only and read in chunks; a NUL byte in the first bytes marks a file binary. */
export const FS_EDIT_MAX_BYTES = 32 * MIB;
/** A node without a per-read limit accepts one MiB, independent of the current transfer size. */
export const FS_LEGACY_EDIT_MAX_BYTES = MIB;
export const FS_VERSION_CACHE_ENTRIES = 128;
/** Clients send at most this much source per call, before escaping or base64 encoding. */
export const FS_CHUNK_BYTES = MIB;
/** Leave space for the envelope in the client's 16 MiB frame. A comparison is a single reply. */
export const FS_DIFF_MAX_BYTES = 12 * MIB;
export const FS_WRITE_MAX_SLOTS = 4;
export const FS_WRITE_IDLE_MS = 2 * MINUTE_MS;
export const FS_BINARY_SNIFF_BYTES = 8 * 1024;
/** File panel watches merge changes within this window. */
export const FS_WATCH_COALESCE_MS = 500;
/** The Windows project picker gives all drive letters one shared deadline. */
export const FS_DRIVE_PROBE_TIMEOUT_MS = 400;
/** `fs/search` returns at most this many candidates when the caller gives no limit. */
export const FS_SEARCH_DEFAULT_LIMIT = 20;

/** A walk stops after this many directory entries so searching a huge folder stays bounded. */
export const FS_SEARCH_MAX_ENTRIES = 50_000;

/** Moving a path to the operating system's trash must finish within this time. */
export const TRASH_TIMEOUT_MS = 30 * SECOND_MS;

/** One-time tokens: invitations and node join commands. */
/** File panel download links expire after this. */
export const FS_DOWNLOAD_TTL_MS = 10 * MINUTE_MS;
/** Bound temporary spool disk usage even when many downloads are prepared at once. */
export const FS_DOWNLOAD_MAX_SLOTS = 16;
/** A node reads a verified file in bounded chunks while uploading it to the hub. */
export const FS_DOWNLOAD_CHUNK_BYTES = 64 * 1024;

/** Request ids are remembered (hub `requests`, node `requests.json`) this long. */
export const REQUEST_KEEP_MS = DAY_MS;
/** Audit entries and withdrawn notifications are kept this long. */
export const AUDIT_KEEP_DAYS = 180;
export const NOTIFICATIONS_KEEP_DAYS = 7;
/** Inbox entries that are over are remembered this long, so that reading a session again does not bring them back. */
export const INBOX_KEEP_DAYS = 90;
/** Cleanup jobs delete at most this many rows per transaction, so no run holds locks for long. */
export const CLEANUP_BATCH = 500;
/** How often each cleanup job runs when its last run left nothing behind. */
export const CLEANUP_INTERVAL_MS = HOUR_MS;
/** Emptying the terminal log waits this long for its lock: the writes of sessions queue behind it. */
export const TERMINAL_LOG_LOCK_TIMEOUT_MS = SECOND_MS;
/** The hub's job runner takes this many due `jobs` rows at a time. */
export const JOB_BATCH = 50;
/** The runner looks at `jobs` at least this often, even when nothing is due sooner (a clock that jumped, a lost wake). */
export const JOB_MAX_SLEEP_MS = HOUR_MS;
/** A failed job waits this long before its first retry, doubling up to the max (kinds may declare their own). */
export const JOB_RETRY_FIRST_MS = MINUTE_MS;
export const JOB_RETRY_MAX_MS = HOUR_MS;
/** A job that gave up stays in `jobs` (state `failed`, for diagnostics) this long. */
export const FAILED_JOB_KEEP_MS = 7 * DAY_MS;
/** How often the hub forgets rate-limit entries whose window has passed. */
export const LIMITER_PRUNE_INTERVAL_MS = MINUTE_MS;
/** How often the hub lets time pass for its aggregator: pings, silent links, reconnecting. */
export const HUB_TICK_INTERVAL_MS = 250;
/** Recheck advertised interfaces even when no application traffic crosses the hub. */
export const HUB_ADDRESS_INTERVAL_MS = 15 * SECOND_MS;
/** Only for client input writes explicitly refused as retryable. Never replay an uncertain delivery. */
export const INPUT_RETRY_WINDOW_MS = 5 * MINUTE_MS;
export const INPUT_RETRY_FIRST_MS = SECOND_MS;
export const INPUT_RETRY_MAX_MS = 15 * SECOND_MS;

/** A configured relay waits for direct connections. While on relay, check for a return home. */
export const RELAY_DELAY_MS = 2 * SECOND_MS;
export const DIRECT_RECHECK_MS = 30 * SECOND_MS;
export const DIRECT_STABLE_MS = 120 * SECOND_MS;
export const DIRECT_BACKOFF_MAX_MS = 300 * SECOND_MS;
export const TAILSCALE_STATUS_TIMEOUT_MS = 2 * SECOND_MS;
/** A notification's preview (the start of a question or reply) is cut to this many characters. */
export const NOTIFY_PREVIEW_MAX_CHARS = 140;
/** Interval between SSE heartbeat comments on a notification stream. */
export const NOTIFY_HEARTBEAT_MS = 30 * SECOND_MS;
/** How many sessions a client can say are on screen at once. */
export const PRESENCE_SESSIONS_MAX = 8;
/** Interval for coalescing presence reports during continuous activity. */
export const PRESENCE_REPORT_INTERVAL_MS = 30 * SECOND_MS;
/** A phone is notified when the desktop alert was not acted on for this long. */
export const PLUGIN_EVENT_NOTICE_MS = 1000;
export const PUSH_ESCALATE_MS = 3 * MINUTE_MS;
export const APNS_JWT_REFRESH_MS = 50 * MINUTE_MS;
export const APNS_REQUEST_TIMEOUT_MS = 15 * SECOND_MS;

/** `task/preview` and `task/get`: upcoming runs shown by default, and at most. */
export const TASK_PREVIEW_DEFAULT = 3;
export const TASK_PREVIEW_MAX = 10;

/** Business database connections give up on a statement or a lock after these. */
export const DB_STATEMENT_TIMEOUT_MS = 5 * SECOND_MS;
export const DB_LOCK_TIMEOUT_MS = 2 * SECOND_MS;

/**
 * Rate limits for one-time codes, per source address (pairing, node join): after this many failures within the
 * window, each further attempt waits, doubling from the base delay up to the longest. A success clears the count.
 */
export const CODE_FREE_FAILURES_PER_ADDRESS = 20;
export const CODE_FAILURE_WINDOW_MS = 15 * MINUTE_MS;
export const CODE_BACKOFF_BASE_MS = 30 * SECOND_MS;
export const CODE_BACKOFF_MAX_MS = 15 * MINUTE_MS;
/** Credentials and one-time tokens are this many random bytes; only their SHA-256 is stored. */
export const SECRET_BYTES = 32;
/** A credential's `last_used_at` is written at most this often. */
export const CREDENTIAL_TOUCH_MS = MINUTE_MS;
/** Connections the hub keeps open. PGlite serves one at a time, so development and tests pass 1. */
export const DB_POOL_SIZE = 10;

/** The Postgres advisory lock the schema check holds, so only one hub works on the schema at a time ("COVE"). */
export const SCHEMA_ADVISORY_LOCK_KEY = 0x434f5645;
/** Format version stamped on every node local JSON file (`~/.cove/node/*.json`). */
export const NODE_LOCAL_FORMAT_VERSION = 1;

/** The herdr-core protocol generation and the oldest version this Cove uses (terminals.md §3). */
export const HC_PROTOCOL_GENERATION = 1;
export const MIN_HC_VERSION = "0.1.23";
export const HC_LAUNCHD_LABEL = "com.cove.hc";
/** Raw terminal output the bridge keeps for replay (1 MiB). */
export const NODE_TERMINAL_REPLAY_BYTES = MIB;
/** Default PTY size when no size was given yet: a client takes control and sets its own as soon as it shows the terminal. */
export const NODE_DEFAULT_COLS = 120;
export const NODE_DEFAULT_ROWS = 36;
/** Lines of scrollback the node's emulator keeps per terminal, for the picture a client gets when it attaches. */
export const NODE_TERMINAL_SCROLLBACK = 2000;
/** Maximum time to hold a synchronized terminal repaint if the program never ends it. */
export const TERMINAL_FRAME_TIMEOUT_MS = SECOND_MS;
/** Paper colors and the host's nominal cell until a viewer reports device pixels. */
export const DEFAULT_TERMINAL_DISPLAY: TerminalDisplay = { fg: "#25272c", bg: "#ffffff", cursor: "#25272c", cell: [10, 20] };
/** What agent terminals say they are when the inherited environment says nothing better (or `dumb`). */
export const CHILD_TERM = "xterm-256color";
/** Every client draws the terminal with xterm.js, which shows 24-bit color. */
export const CHILD_COLORTERM = "truecolor";
/** How long a terminal host may take to answer a call before it counts as unavailable. */
export const TERMINAL_HOST_TIMEOUT_MS = 5 * SECOND_MS;
/** Deadline for reading local Git worktree metadata. */
export const GIT_INSPECT_TIMEOUT_MS = 5 * SECOND_MS;
/** Deadline for adding, removing or restoring a Git worktree. */
export const GIT_WORKTREE_TIMEOUT_MS = 15 * SECOND_MS;
/** Allow a hand-started foreground agent to exit before escalating its signal. */
export const TERMINAL_FOREGROUND_GRACE_MS = 5 * SECOND_MS;
/** Reconnect backoff for a terminal host's connections. */
export const TERMINAL_HOST_RECONNECT_INITIAL_MS = SECOND_MS;
export const TERMINAL_HOST_RECONNECT_MAX_MS = 30 * SECOND_MS;

/** Control-link reconnect backoff bounds. */
export const NODE_RECONNECT_INITIAL_MS = SECOND_MS;
export const NODE_RECONNECT_MAX_MS = 30 * SECOND_MS;
/** Periodic tick interval for the bridge engine and shipped store. */
export const NODE_TICK_INTERVAL_MS = 250;
/** Check whether a hand-started agent has returned its terminal to the shell. */
export const TERMINAL_FOREGROUND_INTERVAL_MS = 2 * SECOND_MS;
/** Number of acknowledged records between outbox checkpoints. */
export const OUTBOX_CHECKPOINT_EVERY = 256;
/** Default timeout waiting for a node control-link request (`launch_params`, `cli_call`, ...). */
export const NODE_REQUEST_TIMEOUT_MS = 30 * SECOND_MS;
/** A launch the hub never heard back about is forgotten after this; by then its `sessions` row decides. */
export const LAUNCH_IN_FLIGHT_TTL_MS = 10 * MINUTE_MS;
/** Time without progress allowed while connecting to the hub or reading an HTTP reply. */
export const HUB_TRANSPORT_TIMEOUT_MS = 15 * SECOND_MS;
/** The node pings its control connection this often; one that stays silent through two pings is dead. */
export const HUB_CONTROL_PING_MS = 20 * SECOND_MS;
/** Pause before a broken download goes on. */
export const HUB_DOWNLOAD_RETRY_MS = 2 * SECOND_MS;
/** A download without a new byte for this long has failed. Longer than it takes to notice that an address is gone. */
export const HUB_DOWNLOAD_STALL_MS = 5 * MINUTE_MS;
/** Bounds a line of JSON on the local hub administration socket. */
export const ADMIN_MAX_FRAME_BYTES = 64 * 1024;
/** Bounds one hub WebSocket message independently of the ABP frames it may carry. */
export const HUB_WS_MAX_MESSAGE_BYTES = 32 * MIB;
/** The largest HTTP body the hub's listener takes; uploads check the domain's attachment limit themselves. */
export const HUB_MAX_REQUEST_BODY_BYTES = 16 * 1024 * MIB;
/** The oldest app versions the hub lets connect (`min_client`): none is turned away while nothing is released. */
export const MIN_CLIENT_VERSION = { desktop: "0.0.0", ios: "0.0.0" } as const;

/** A supervised process asks its service manager to start the installed update. */
export const UPDATE_RESTART_EXIT = 75;
export const UPDATE_PROBE_MS = 5 * SECOND_MS;
/** Windows scans a newly downloaded executable on first launch. */
export const WINDOWS_UPDATE_PROBE_MS = 30 * SECOND_MS;
/** Maximum time for the migration beside the running hub, with its backup and the wait for one already running. */
export const HUB_UPDATE_MIGRATION_MS = 2 * HOUR_MS;
/** Maximum time for a trial's pre-migration backup and schema changes together, when the running hub could not do them. */
export const HUB_UPDATE_PREPARATION_MS = 10 * MINUTE_MS;
/** Time to hear from a trial, and then to become healthy after preparation. */
export const HUB_UPDATE_HEALTH_MS = 30 * SECOND_MS;

/** The version of `cove-plugin.json` and `cove-library.json` this Cove reads. */
export const PLUGIN_MANIFEST_SCHEMA = 1;
/** The plugin protocol spoken over a plugin's standard input and output. */
export const PLUGIN_PROTOCOL_VERSION = 1;
/** `mcp__cove__<key>__<tool>` stays under the 64 characters the strictest model interfaces take. */
export const PLUGIN_ID_MAX_CHARS = 20;
export const PLUGIN_TOOL_NAME_MAX_CHARS = 30;
/** A name, a label, a one-line description in a manifest. */
export const PLUGIN_TEXT_MAX_CHARS = 200;
/** The most settings, event types or tools one manifest lists. */
export const PLUGIN_FIELDS_MAX = 100;
/** Cloning a repository the hub cannot read, on the device of whoever installs from it. */
export const PLUGIN_CLONE_TIMEOUT_MS = 2 * MINUTE_MS;
export const PLUGIN_ICON_MAX_BYTES = 128 * 1024;
export const PLUGIN_SKILL_MAX_BYTES = 32 * 1024;
/** Bound the whole input, including the instruction, envelope and any title-only history. */
export const PLUGIN_EVENT_INPUT_MAX_BYTES = 6 * MIB;
export const PLUGIN_EVENT_TITLE_MAX_CHARS = 200;
export const PLUGIN_EVENT_SUMMARY_MAX_CHARS = 500;
export const PLUGIN_EVENT_BODY_MAX_CHARS = 64 * 1024;
export const PLUGIN_EVENTS_KEEP_MS = 30 * DAY_MS;
/** How often the hub looks for new versions in plugin libraries. */
export const PLUGIN_LIBRARY_CHECK_MS = DAY_MS;
/** An uploaded folder or a repository's archive, as it is transferred. */
export const PLUGIN_PACKAGE_MAX_BYTES = 50 * MIB;
/** A folder's files before they are packed: beyond this none is read, so that picking a large folder by mistake costs nothing. */
export const PLUGIN_FOLDER_MAX_BYTES = 200 * MIB;
/** One message of the plugin protocol. */
export const PLUGIN_LINE_MAX_BYTES = 2 * MIB;
/** A tool's whole result, as JSON. */
export const PLUGIN_RESULT_MAX_BYTES = MIB;
export const PLUGIN_LOG_LINES = 500;
export const PLUGIN_LOG_LINE_MAX_CHARS = 2000;
/** A plugin answers `initialize` within this, or did not start. */
export const PLUGIN_START_TIMEOUT_MS = 30 * SECOND_MS;
export const PLUGIN_CALL_TIMEOUT_MS = 30 * SECOND_MS;
export const PLUGIN_APPROVAL_TTL_MS = DAY_MS;
export const PLUGIN_APPROVAL_WAIT_MS = 40 * SECOND_MS;
export const PLUGIN_PREVIEW_TIMEOUT_MS = 15 * SECOND_MS;
export const PLUGIN_APPROVAL_SWEEP_MS = MINUTE_MS;
export const PLUGIN_TOOL_TIMEOUT_MS = MINUTE_MS;
/** How long `cove mcp` and `cove plugin call` wait for a tool: longer than the hub, so that the hub says what happened. */
export const PLUGIN_TOOL_WAIT_MS = 75 * SECOND_MS;
/** How often `cove mcp` looks whether the tools changed. */
export const MCP_TOOLS_POLL_MS = 30 * SECOND_MS;
/** An agent that starts waits this long for the list; a later one is announced to it. */
export const MCP_TOOLS_WAIT_MS = 3 * SECOND_MS;
/** How long an agent waits for a tool: longer than `cove mcp`, whose answer says whether to call again. */
export const AGENT_TOOL_TIMEOUT_S = 90;
/** The next step of a sign-in that waits for a person at a page or a code. */
export const PLUGIN_LOGIN_TIMEOUT_MS = 10 * MINUTE_MS;
export const PLUGIN_PING_INTERVAL_MS = 30 * SECOND_MS;
/** Unanswered pings in a row before a plugin is restarted. */
export const PLUGIN_PINGS_MISSED_MAX = 2;
export const PLUGIN_RESTART_INITIAL_MS = SECOND_MS;
export const PLUGIN_RESTART_MAX_MS = 5 * MINUTE_MS;
/** Failed starts in a row before clients are told. */
export const PLUGIN_FAILURES_SHOWN = 3;
/** A plugin that stayed up this long starts again without a longer wait. */
export const PLUGIN_STABLE_MS = MINUTE_MS;
/** Between asking a plugin to end and ending it. */
export const PLUGIN_STOP_GRACE_MS = 5 * SECOND_MS;
/** Installing the packages of a plugin's `bun.lock`. */
export const PLUGIN_PACKAGES_TIMEOUT_MS = 2 * MINUTE_MS;
/** Reading a repository: each request. */
export const PLUGIN_FETCH_TIMEOUT_MS = MINUTE_MS;

/** Per approval or event card. Lengths count UTF-16 code units after making controls visible. */
export const CARD = { blocks: 64, items: 100, label: 256, title: 4096, verb: 16, id: 128, value: 8192, text: 131072, bytes: 512 * 1024 } as const;

/** Poll the hosted turn, allowing several missed CLI wait renewals before delivery. */
export const REPORT_POLL_MS = 3000;
export const REPORT_WAIT_MS = 12000;
export const REPORT_REPLY_CHARS = 2000;
/** How long a cancelled letter can still be sent from the composer its text went back to. */
export const REPORT_DRAFT_MS = 10 * MINUTE_MS;
/** A sender that takes its own letter back is noted just after the letter is cancelled. */
export const REPORT_WITHDRAWN_MS = 2 * REPORT_POLL_MS;
