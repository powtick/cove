// The browser preview drives the same session-local sample and event reducer as the phone.
import { SessionWork } from "@design/fixtures/background.js";
import samples from "@design/fixtures/background.json";
import variants from "@design/fixtures/background-cards.json";
import { create } from "zustand";
import { buildRespondParams, type InteractionReply } from "../data/session-actions";
import { useSettings } from "../settings/store";
import { DELAY, makeT, type Phase, STRINGS } from "../shared";
import { useStore } from "../store";
import { type Event, type Notice, type SampleWork, type State, useSource } from "./state";

export type { Entry, Group, Work } from "./state";

export const useSampleTime = create<string | null>()(() => null);
const SECOND = 1000;

const log: unknown[] = [];
const allowed = (notice: Notice) => {
  const settings = useSettings.getState().notify;
  return notice.category === "error" ? settings.error : !!notice.item && settings.needsYou;
};

export function useSample(session?: string) {
  const source = useSource((s) => (session && s?.work.session !== session ? null : s));
  return source?.work;
}
export const useBanner = () => useSource((s) => s?.banner);
export const useDetail = () => useSource((s) => s?.detail);
export function closeDetail() {
  useSource.setState({ detail: null });
}

function publish(state: State) {
  const { work } = state;
  useSource.setState(state);
  const phase: Phase =
    work.pending || work.state.startup_blocked || work.state.activity === "waiting" ? "asking" : work.state.error ? "failed" : work.state.activity === "working" ? "running" : "stopped";
  useStore.setState(({ snap }) => ({
    snap: { ...snap, sessions: snap.sessions.map((s) => (s.id === work.session ? { ...s, phase, title: work.sample.title, backgroundCount: work.count, since: work.state.since } : s)) },
  }));
}

export function showAgent(session: string, id: string) {
  useStore.getState().openReader({ kind: "agent", id: session, agent: id });
}

export function openBanner() {
  const state = useSource.getState();
  if (!state?.banner) return;
  const { work, banner } = state;
  useSource.setState({ banner: null });
  useStore.getState().openSession(work.session);
  const entry = banner.item && work.byId.get(banner.item);
  if (!entry) return;
  if (entry.group === "agent") showAgent(work.session, entry.id);
  else {
    useStore.getState().closeReader();
    useSource.setState({ detail: entry.id });
  }
}

function receive(event: Event) {
  const source = useSource.getState();
  if (!source) return;
  const { work } = source;
  const accepted = event.type === "answer" && work.isSubmitting && event.key === work.response?.params.idempotency_key && !event.error;
  const notices = work.receive(event).filter(allowed);
  const reader = useStore.getState().reader;
  if (accepted && reader?.kind === "plan" && reader.id === work.session) useStore.getState().closeReader();
  publish({ ...source, revision: source.revision + 1, notices: [...source.notices, ...notices], banner: notices.at(-1) ?? source.banner });
}

export function dispatchSample(command: unknown, event: Event) {
  const source = useSource.getState();
  if (!source || !command) return;
  log.push(command);
  useSource.setState({ revision: source.revision + 1 });
  if (!source.hold) window.setTimeout(() => receive(event), DELAY.load);
}

export function respond(work: SampleWork, reply?: InteractionReply) {
  const r = work.pending;
  if (!r) return;
  const key = crypto.randomUUID();
  const params = reply ? buildRespondParams({ session: work.session, interaction: r.id, occurrence: r.occurrence, idempotency_key: key }, r, reply) : undefined;
  const sent = work.respond(params, key);
  if (!sent) return;
  const { action, ...rest } = sent;
  dispatchSample({ action: "interaction/respond", ...rest, ...(action && { choice: action }) }, { type: "answer", key: sent.idempotency_key });
}

/** Only installed by the browser preview. Tests supply changes through the same event path. */
export function initBackground(query: URLSearchParams) {
  const sample = Object.entries(samples).find(([name]) => name === query.get("background"))?.[1];
  if (!sample) return;
  const variant = Object.entries(variants).find(([name]) => name === query.get("card"))?.[1];
  const data = structuredClone(sample);
  if (query.has("reject") && "session.agent_message@1" in data.capabilities) data.capabilities["session.agent_message@1"].while_running = "reject";
  const t = makeT(STRINGS[useStore.getState().lang]);
  const work = new SessionWork({ ...data, ...(variant && { interactions: [variant] }) }, t("background.fallbackName")) as SampleWork;
  const hold = query.get("still") === "1";
  if (!hold) {
    const base = Date.parse(work.sample.now) - performance.now();
    window.setInterval(() => {
      work.sample.now = new Date(base + performance.now()).toISOString();
      useSampleTime.setState(work.sample.now);
    }, SECOND);
  }
  publish({ work, revision: 0, notices: work.initialNotices.filter(allowed), banner: null, detail: null, hold });
  useStore.getState().openSession(work.session);
  return {
    log: () => log,
    snapshot: () =>
      structuredClone({ type: "snapshot", state: work.state, turns: work.sample.turns, interactions: work.interactions, items: work.items, tails: work.sample.tails, events: work.sample.events }),
    receive,
    notices: () => useSource.getState()?.notices,
    notify: (item: string) => useSource.setState((s) => ({ banner: s?.notices.find((n) => n.item === item && allowed(n)) ?? null })),
  };
}
