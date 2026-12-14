// What the gateway does with each ABP method a client sends on `/abp`, and which of them a CLI may send over
// `cli_call` (docs/architecture/api.md §3.1). Every ABP method is listed; one ABP adds later is refused until it is
// listed here (the table test fails first).

/**
 * What the gateway writes into `ext._cove` before passing the request on:
 * - `from`: the input author (`Actor`).
 * - `by`: who answered a card or requested an interrupt or close, and which route they used (`via`).
 * - `session`: the creator, worktree and service of a new session (`Session.ext._cove`);
 * - `launch`: the in-flight launch id the node asks its launch parameters with.
 */
export type Stamp = "from" | "by" | "session" | "launch";

export type AbpPolicy =
  | { readonly kind: "pass"; readonly stamps: readonly Stamp[]; readonly also?: string }
  | { readonly kind: "gateway"; readonly also: string }
  | { readonly kind: "reject"; readonly instead?: string };

const session = (also?: string, ...stamps: Stamp[]): AbpPolicy => ({ kind: "pass", stamps, ...(also === undefined ? {} : { also }) });
const reject = (instead?: string): AbpPolicy => ({ kind: "reject", ...(instead === undefined ? {} : { instead }) });

const PROMPT = "Writes `ref` attachments into `file_uses`; switches a pending service first (fails with `service_switch_failed`, nothing sent).";
const TERMINAL = "Remembers which channel belongs to which session, to close it when the session is revoked.";

export const ABP_POLICY = {
  initialize: { kind: "gateway", also: "Answers with the aggregator's capabilities minus `bridge.import@1`; refuses clients older than `min_client` (`client_outdated`)." },
  ping: { kind: "gateway", also: "Answered by the gateway." },
  "hosts/list": { kind: "pass", stamps: [], also: "Uses current device names in hosts/list replies and hosts/changed notifications. All other fields pass through." },
  "sessions/list": reject("session/list"),
  "sessions/watch": reject("session/list"),
  "sessions/import": reject(),
  "session/create": reject("session/create"),
  "session/resume": reject("session/resume"),
  "session/adopt": reject(),
  "session/close": session("Setup terminals only by the client that started them; the hub archives on exit or when terminate confirms the known session has no live process.", "by"),
  "session/subscribe": session("Remembers which sessions this connection subscribed to."),
  "session/unsubscribe": session(),
  "session/history": session(),
  "session/turn": session(),
  "item/content": session("Reads hosted storage when the node is offline."),
  "session/set_meta": session("Only `title`; `archived` is set by the hub alone; an `ext` patch holding `_cove` is `forbidden`."),
  "session/prompt": session(PROMPT, "from"),
  "session/steer": session(PROMPT, "from"),
  "session/command": session(PROMPT, "from"),
  "session/interrupt": session(undefined, "by"),
  "session/agent_message": session(),
  "session/background_stop": session(),
  "input/cancel": session(),
  "input/resume": session(),
  "input/update": session(undefined, "from"),
  "input/move": session(),
  "input/send_now": session(),
  "session/rewind": session(),
  "session/fork": { kind: "pass", stamps: ["session", "launch"], also: "Worktree, subdir and service come from the parent." },
  "session/set_config": session(),
  "session/action": session(),
  "interaction/respond": session("Withdraws the notification of the card.", "by"),
  "interaction/approve_edited": session("Withdraws the notification of the card.", "by"),
  "interaction/release": session("Withdraws the notification of the card.", "by"),
  "terminal/attach": session(TERMINAL),
  "terminal/detach": session(TERMINAL),
  "terminal/resize": session(TERMINAL),
  "terminal/take_control": session(TERMINAL),
} as const satisfies Record<string, AbpPolicy>;

export type AbpMethod = keyof typeof ABP_POLICY;

/** ABP methods with a single reply and no client connection state that `cove` exposes. */
export const CLI_ABP_METHODS = [
  "session/prompt",
  "input/send_now",
  "input/cancel",
  "interaction/respond",
  "session/interrupt",
  "session/agent_message",
  "session/background_stop",
  "session/close",
] as const satisfies readonly AbpMethod[];
const CLI_ABP_SET: ReadonlySet<string> = new Set(CLI_ABP_METHODS);

export function isCliAbpMethod(method: string): method is (typeof CLI_ABP_METHODS)[number] {
  return CLI_ABP_SET.has(method);
}
