import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import { confirmForkOnHub, confirmRewindOnHub, previewForkOnHub, previewRewindOnHub } from "../data/actions";
import { live } from "../data/live";
import { outgoingTranscript, useOutgoing } from "../data/outbox";
import { useSessionLaunch, useSummaryError, type useTimeline } from "../data/page";
import { unscoped } from "../data/view";
import {
  asSent,
  attentionOf,
  createSession,
  INTERRUPT_RESULTS,
  type InterruptResult,
  type Lang,
  markSeen,
  SAMPLE_STOP_MS,
  type Session,
  type Snapshot,
  STRINGS,
  setPhase,
  stoppedTurn,
} from "../shared";
import { showing, useStore } from "../store";
import { commandsOf, type Transcript, type Turn, transcriptOf } from "../transcript";
import { type Problem, problemOf, waitLeft } from "./connection";
import { type Picked, putBack } from "./drafts";

/**
 * What happens to conversations in this window on top of the sample (the product gets all of it
 * from the hub): messages sent, the agent's own commands (/compact, /clear, /goal), interrupts, rewinds
 * and forks, and the preview a rewind or a fork shows before it is confirmed.
 */

/** Hub-provided preview payload for two-step rewind / fork. */
export interface HubHistoryPreview {
  readonly token: string;
  readonly turns?: readonly string[];
  readonly files?: readonly ("restore" | "keep")[] | "shared" | "copied" | "unknown";
  readonly returnsText?: string;
}

/** A rewind or a fork waiting for its confirmation: the conversation marks the turns after `turn`. */
export interface Preview {
  id: string;
  turn: number;
  kind: "rewind" | "fork";
  hub?: HubHistoryPreview;
}

interface ExtrasState {
  sent: Record<string, Turn[]>;
  /** Rewound sessions: the last turn kept, and when it was sent. */
  rewound: Record<string, { turn: number; at: string }>;
  /** Forked sessions: where they came from and up to which turn. */
  forks: Record<string, { from: string; turn: number }>;
  /** Goals set or cleared here (null: cleared). */
  goals: Record<string, NonNullable<Transcript["goal"]> | null>;
  preview: Preview | null;
  /** A session created here: its first message as written (the whole prompt, the attachments). */
  firsts: Record<string, Turn>;
  /** The sample's unsent messages taken away (resent or deleted), by when they were written. */
  gone: Record<string, string[]>;
  discarded: Record<string, boolean>;
  /** Sessions whose turn is being interrupted here: from the press until the sample's hub answers (flows §4). */
  interrupting: Record<string, true>;
  /** Turns an interrupt ended, each by when it was written (`from.at`), and whether the agent confirmed it (events.md E5). */
  stops: Record<string, Record<string, NonNullable<Turn["stopped"]>>>;
  /** Dev panel: what the sample's hub answers an interrupt with. */
  interruptResult: InterruptResult;
  setInterruptResult(result: InterruptResult): void;
  /** Dev panel: a hub that answers slowly, so a conversation opened stays on its way (states.md §3, `?slow=1`). */
  slow: boolean;
  setSlow(slow: boolean): void;
  /** Interrupts the running turn once (flows §4): “Interrupting”, the stop button grey, until the hub answers. */
  interrupt(session: Session): void;
  /** The sample's hub answers an interrupt (E5 2a, 2b); nothing when none waits or the turn is already over (E5 3). */
  settleInterrupt(id: string, result: Exclude<InterruptResult, "hold">): void;
  /** An unsent message deleted, or taken away to be sent again (`resend`). */
  dropUnsent(session: Session, at: string, resend?: boolean): void;
  /**
   * What was sent while the connection was in its grace (states.md §2): sent once it is back (`true`),
   * or marked unsent once the grace is over.
   */
  settleWaiting(session: Session, delivered: boolean): void;
  setFirst(id: string, text: string, attachments: Picked[]): void;
  /** `steer`: a queued message sent into the running turn instead of waiting for it to end. */
  send(session: Session, text: string, attachments: Picked[], how?: "send" | "steer"): void;
  showPreview(preview: Preview | null): void;
  /** Starts a rewind or fork preview; on a hub session, calls the hub preview step first. */
  beginPreview(id: string, turn: number, kind: "rewind" | "fork", turnIds?: readonly string[]): void;
  /** `files`: a rewind's choice about the files (agents that cannot restore them always keep them). */
  confirm(files?: "restore" | "keep"): void;
}

const fresh = () => ({ sent: {}, rewound: {}, forks: {}, goals: {}, firsts: {}, gone: {}, discarded: {}, interrupting: {}, stops: {}, preview: null });

const query = new URLSearchParams(location.search);
const asked = query.get("interrupt");

/** What was written in the box: one of the agent's own commands (/goal with its text, /compact, /clear), or a plain message. */
function commandOf(trimmed: string): { command: NonNullable<Turn["command"]> | null; text: string } {
  const goal = /^\/goal(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (goal) return { command: "goal", text: (goal[1] ?? "").trim() };
  if (trimmed === "/compact") return { command: "compact", text: trimmed };
  if (trimmed === "/clear") return { command: "clear", text: trimmed };
  return { command: null, text: trimmed };
}

function startHubPreview(id: string, turn: number, kind: "rewind" | "fork", turnIds: readonly string[], setPreview: (preview: Preview) => void): void {
  if (kind === "rewind") {
    const toTurn = turnIds.slice(turn + 1).find(Boolean);
    if (!toTurn) return;
    runDetached(
      "session.rewind_preview",
      previewRewindOnHub(id, toTurn).then((res) => {
        if (!res) return;
        setPreview({ id, turn, kind, hub: { token: res.token, turns: res.turns, files: res.files, ...(res.returns_text ? { returnsText: res.returns_text } : {}) } });
      }),
    );
    return;
  }
  const atTurn = turnIds[turn];
  if (!atTurn) return;
  runDetached(
    "session.fork_preview",
    previewForkOnHub(id, atTurn).then((res) => {
      if (res) setPreview({ id, turn, kind, hub: { token: res.token, files: res.files } });
    }),
  );
}

function runHubConfirm(p: Preview & { hub: HubHistoryPreview }, files: "restore" | "keep" | undefined): void {
  if (p.kind === "rewind") {
    runDetached(
      "session.rewind",
      confirmRewindOnHub(p.id, p.hub.token, files ?? "keep").then((ok) => {
        if (ok && p.hub.returnsText) putBack(p.id, p.hub.returnsText);
      }),
    );
    return;
  }
  runDetached("session.fork", confirmForkOnHub(p.id, p.hub.token));
}

/** Why a message to a machine out of reach did not get through (states.md §1): the device off, a version this App or the hub cannot use. */
function unsentCode(p: Problem): string {
  if (p.kind === "offline") return "host_unreachable";
  return p.kind === "clientOutdated" ? "client_outdated" : "hub_outdated";
}

/**
 * A message sent here, and how it goes (states.md §2): `now`; `waits` with the hub out of reach, still in
 * its grace, shown as usual until it is back; `refused` when anything else keeps it from the device (the
 * hub keeps nothing for later). A command is the agent's own business: it leaves a line and the session
 * stays as it was; anything else that goes now starts a turn (`snap`).
 */
function sending(session: Session, text: string, attachments: Picked[]): { turn: Turn; goes: "now" | "waits" | "refused"; snap: Snapshot } {
  const main = useStore.getState();
  const { command, text: line } = commandOf(text.trim());
  const problem = problemOf(main.snap, session.machine);
  const goes = problem === null ? "now" : problem.kind === "unreachable" ? "waits" : "refused";
  const rejected = goes === "now" && commandsOf(main.lang).some((c) => c.interactive && c.name === text.trim().split(/\s+/, 1)[0]);
  const snap = rejected || command || goes !== "now" ? main.snap : setPhase(main.snap, session.id, "running");
  let how: Partial<Turn> = command ? { command } : { live: true };
  if (rejected) how = { unsent: { code: "command_interactive", canRetry: false } };
  else if (problem && goes === "refused") how = { unsent: { code: unsentCode(problem) } };
  else if (goes === "waits") how = { sending: true };
  const turn: Turn = {
    from: { kind: "you", device: STRINGS[main.lang].detail.thisDevice, at: snap.now },
    text: line,
    ...how,
    ...(attachments.length > 0 ? { attachments: asSent(attachments) } : {}),
  };
  return { turn, goes, snap };
}

export const useExtras = create<ExtrasState>()((set, get) => ({
  ...fresh(),
  interruptResult: INTERRUPT_RESULTS.find((r) => r === asked) ?? "interrupted",
  setInterruptResult: (interruptResult) => set({ interruptResult }),
  slow: query.get("slow") === "1",
  setSlow: (slow) => set({ slow }),
  interrupt: (session) => interruptSample(session.id),
  settleInterrupt: (id, result) => settleSampleInterrupt(id, result),
  send: (session, text, attachments, how = "send") => {
    const main = useStore.getState();
    const id = session.id;
    const { turn, goes, snap } = sending(session, text, attachments);
    // Recorded once it really goes (settleWaiting); one that did not get through is not sent at all.
    if (goes === "now") {
      useStore.setState({ snap });
      if (how === "steer") main.steer(id);
      else main.send(id);
    }
    set((s) => ({
      discarded: { ...s.discarded, [id]: false },
      sent: { ...s.sent, [id]: [...(s.sent[id] ?? []), turn] },
      ...(turn.command === "goal" && goes !== "refused" ? { goals: { ...s.goals, [id]: turn.text ? { text: turn.text } : null } } : {}),
    }));
    if (goes === "waits") settleAll();
  },
  setFirst: (id, text, attachments) => {
    const session = useStore.getState().snap.sessions.find((x) => x.id === id);
    if (!session) return;
    const turn: Turn = {
      from: { kind: "you", device: STRINGS[useStore.getState().lang].detail.thisDevice, at: session.since },
      text: text.trim(),
      live: true,
      ...(attachments.length > 0 ? { attachments: asSent(attachments) } : {}),
    };
    set((s) => ({ firsts: { ...s.firsts, [id]: turn } }));
  },
  dropUnsent: (session, at, resend = false) => {
    const turn = transcriptView(session, useStore.getState().lang, get()).turns.find((x) => x.unsent && x.from.at === at);
    if (!turn) return;
    set((s) => ({
      discarded: { ...s.discarded, [session.id]: !resend && turn.unsent?.canRetry !== false },
      gone: { ...s.gone, [session.id]: [...(s.gone[session.id] ?? []), at] },
      sent: { ...s.sent, [session.id]: (s.sent[session.id] ?? []).filter((x) => x !== turn) },
    }));
    useStore.getState().history(resend ? "resend" : "delete_unsent", session.id, 0);
    if (resend) get().send(session, turn.text, turn.attachments ?? []);
  },
  settleWaiting: (session, delivered) => {
    const waiting = (get().sent[session.id] ?? []).filter((x) => x.sending);
    if (waiting.length === 0) return;
    set((s) => ({
      sent: {
        ...s.sent,
        [session.id]: (s.sent[session.id] ?? []).map(({ sending, ...x }) => (!sending ? x : delivered ? { ...x, live: true } : { ...x, unsent: { code: "delivery_timeout" } })),
      },
    }));
    if (!delivered) return;
    const main = useStore.getState();
    useStore.setState({ snap: setPhase(main.snap, session.id, "running") });
    for (const _ of waiting) main.send(session.id);
  },
  showPreview: (preview) => set({ preview }),
  beginPreview: (id, turn, kind, turnIds) => {
    if (live && unscoped(id) && turnIds) startHubPreview(id, turn, kind, turnIds, (preview) => set({ preview }));
    else set({ preview: { id, turn, kind } });
  },
  confirm: (files) => {
    const p = get().preview;
    if (!p) return;
    if (live && unscoped(p.id) && p.hub) {
      set({ preview: null });
      return runHubConfirm({ ...p, hub: p.hub }, files);
    }
    const main = useStore.getState();
    const session = main.snap.sessions.find((x) => x.id === p.id);
    if (!session) return set({ preview: null });
    const view = transcriptView(session, main.lang);
    const at = view.turns[p.turn]?.from.at ?? main.snap.now;
    main.history(p.kind, p.id, p.turn, p.kind === "rewind" ? files : undefined);
    if (p.kind === "rewind") {
      // Later turns are gone, with what they changed; the session is idle at the kept turn.
      const snap = markSeen(setPhase(main.snap, p.id, "stopped"), p.id);
      useStore.setState({ snap });
      set((s) => rewoundTo(s, session, main.lang, p.turn, at));
      return;
    }
    // A fork: a new session at the same place with the turns up to here; this one stays as it is.
    const taken = new Set([...main.snap.sessions, ...main.snap.archived].map((x) => x.id));
    let n = taken.size + 1;
    while (taken.has(`n${n}`)) n += 1;
    const id = `n${n}`;
    const created = createSession(main.snap, { id, machine: session.machine, repo: session.repo, branch: session.branch, agent: session.agent, title: session.title });
    useStore.setState({ snap: markSeen(setPhase(created, id, "stopped"), id) });
    set((s) => ({ preview: null, forks: { ...s.forks, [id]: { from: p.id, turn: p.turn } } }));
    useStore.getState().openSession(id);
  },
}));

/** Interrupts the sample's running turn once; the sample's hub answers after a moment, or never (`hold`). */
function interruptSample(id: string): void {
  const x = useExtras.getState();
  if (x.interrupting[id]) return;
  useExtras.setState((s) => ({ interrupting: { ...s.interrupting, [id]: true } }));
  useStore.getState().interrupt(id);
  const result = x.interruptResult;
  if (result !== "hold") window.setTimeout(() => useExtras.getState().settleInterrupt(id, result), SAMPLE_STOP_MS);
}

function settleSampleInterrupt(id: string, result: Exclude<InterruptResult, "hold">): void {
  const { [id]: waiting, ...interrupting } = useExtras.getState().interrupting;
  if (!waiting) return;
  const main = useStore.getState();
  const session = main.snap.sessions.find((x) => x.id === id);
  if (!session || attentionOf(session) !== "working") return useExtras.setState({ interrupting });
  // The turn ends here: “This turn was interrupted”, or “Couldn't confirm the interrupt” when the agent could not say (E5 2b); the session is idle.
  const at = transcriptView(session, main.lang).turns.at(-1)?.from.at;
  const snap = setPhase(main.snap, id, "stopped");
  useStore.setState({ snap: showing(main, id) ? markSeen(snap, id) : snap });
  const how = result === "interrupted" ? "interrupted" : "unconfirmed";
  useExtras.setState((s) => ({ interrupting, ...(at ? { stops: { ...s.stops, [id]: { ...s.stops[id], [at]: how } } } : {}) }));
}

/** A rewind that keeps turns up to `turn`: what was sent after it goes, and so does an interrupt's line on a later turn. */
function rewoundTo(s: ExtrasState, session: Session, lang: Lang, turn: number, at: string): Partial<ExtrasState> {
  const id = session.id;
  const sent = { ...s.sent };
  const base = baseTurns(session, lang, s).length;
  if (turn < base) delete sent[id];
  else sent[id] = (s.sent[id] ?? []).slice(0, turn - base + 1);
  const kept = Object.entries(s.stops[id] ?? {}).filter(([when]) => Date.parse(when) <= Date.parse(at));
  return { preview: null, sent, rewound: turn < base ? { ...s.rewound, [id]: { turn, at } } : s.rewound, stops: { ...s.stops, [id]: Object.fromEntries(kept) } };
}

let settling = 0;

/**
 * What was sent in a hub's grace, in every session (not only the one on screen): it goes once the hub
 * is back, and turns unsent once the grace is over and the problem is said (states.md §2).
 */
function settleAll(): void {
  window.clearTimeout(settling);
  const { snap } = useStore.getState();
  let next = Number.POSITIVE_INFINITY;
  for (const [id, turns] of Object.entries(useExtras.getState().sent)) {
    if (!turns.some((x) => x.sending)) continue;
    const session = snap.sessions.find((x) => x.id === id);
    if (!session) continue;
    const problem = problemOf(snap, session.machine);
    const left = problem ? waitLeft(problem) : 0;
    if (left > 0) next = Math.min(next, left);
    else useExtras.getState().settleWaiting(session, problem === null);
  }
  if (next < Number.POSITIVE_INFINITY) settling = window.setTimeout(settleAll, next);
}

useStore.subscribe((s, prev) => {
  if (s.snap !== prev.snap) settleAll();
});

useStore.subscribe((s, prev) => {
  if (s.dataset !== prev.dataset) useExtras.setState(fresh());
});

/** The sample's turns for a session, after a fork or a rewind (without what was sent here). */
function baseTurns(session: Session, lang: Lang, x: Pick<ExtrasState, "forks" | "rewound" | "sent" | "goals" | "firsts" | "gone" | "stops">): Turn[] {
  const fork = x.forks[session.id];
  if (fork) {
    const source = useStore.getState().snap.sessions.find((s) => s.id === fork.from);
    const turns = source ? transcriptView(source, lang, x).turns : [];
    return turns.slice(0, fork.turn + 1).map(({ live: _live, stream: _stream, ...t }) => t);
  }
  const first = x.firsts[session.id];
  const turns = first ? [first] : transcriptOf(session, lang).turns;
  const rw = x.rewound[session.id];
  return rw ? turns.slice(0, rw.turn + 1) : turns;
}

/**
 * The conversation as this window shows it: the sample's, cut back by a rewind or copied by a fork,
 * then what was sent here. A rewind or a fork drops what was waiting (a card, the working line, an
 * error): those belonged to turns that are gone.
 */
export function transcriptView(session: Session, lang: Lang, x: Pick<ExtrasState, "forks" | "rewound" | "sent" | "goals" | "firsts" | "gone" | "stops"> = useExtras.getState()): Transcript {
  const sample = transcriptOf(session, lang);
  const fork = x.forks[session.id];
  const rw = x.rewound[session.id];
  const sent = x.sent[session.id] ?? [];
  // Once you send, the sample's live turn is history: it is shown finished.
  const settle = (turns: Turn[]) => (sent.length > 0 ? turns.map(({ live: _live, stream: _stream, ...t }) => t) : turns);
  const gone = new Set(x.gone[session.id] ?? []);
  const stops = x.stops[session.id] ?? {};
  const turns = [...settle(baseTurns(session, lang, x)).filter((t) => !(t.unsent && gone.has(t.from.at))), ...sent].map((t) => {
    const how = stops[t.from.at];
    if (how) return stoppedTurn(t, how);
    if (session.phase !== "asking" && t.steps?.some((step) => step.tool !== "commentary" && step.waiting)) {
      return { ...t, steps: t.steps.map((step) => (step.tool !== "commentary" && step.waiting ? { ...step, waiting: false } : step)) };
    }
    return t;
  });
  const goal = session.id in x.goals ? (x.goals[session.id] ?? undefined) : sample.goal;
  if (fork || rw) {
    return {
      turns,
      goal,
      ...(fork ? { forked: fork.from } : {}),
      ...(rw ? { rewound: rw.at } : {}),
    };
  }
  const { turns: _t, goal: _g, working, pending, error, ...rest } = sample;
  // After a message sent here the sample's working line, card and error belong to the past.
  const waiting = sent.length > 0 ? {} : { ...(working ? { working } : {}), ...(pending ? { pending } : {}), ...(error ? { error } : {}) };
  return { ...rest, ...waiting, turns, goal };
}

/** Hook form: re-renders when anything here changes. */
export function useTranscript(session: Session, lang: Lang, timeline: ReturnType<typeof useTimeline>): Transcript {
  const x = useExtras((s) => s);
  // In the App, the session on screen is the hub's.
  const launch = useSessionLaunch(session.id);
  const outgoing = useOutgoing(session.id);
  const summaryError = useSummaryError(session.id);
  if (timeline) return timeline.transcript;
  if (live && unscoped(session.id)) {
    const pending = outgoingTranscript(outgoing);
    const withWork = !pending.working && (launch?.pending || launch?.starting) ? { ...pending, working: launch.step } : pending;
    return summaryError ? { ...withWork, error: summaryError } : withWork;
  }
  return transcriptView(session, lang, x);
}
