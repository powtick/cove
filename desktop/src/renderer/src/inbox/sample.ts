// The inbox of the browser preview: what a hub does (docs/architecture/inbox.md), in short. What waits or failed is read
// from the sample's sessions; ends come from design/fixtures/inbox.json.

import samplesEn from "@design/fixtures/inbox.en.json";
import samples from "@design/fixtures/inbox.json";
import { eventDemo, sampleMatter } from "../events/sample";
import { splitEntry, usePluginSample } from "../plugins/sample";
import { attentionOf, conversationsOf, type Dataset, domainOfSession, type Matter, type Moved, type Session, tabOf } from "../shared";
import { useStore } from "../store";
import { transcriptOf } from "../transcript";
import { sampleCard } from "./sampleCard";

type Given = Omit<Matter, "domain" | "version" | "state"> & Partial<Pick<Matter, "state">>;
const GIVEN = { zh: samples, en: samplesEn } as Record<"zh" | "en", Record<Dataset, Given[]>>;

const CARDS: Readonly<Record<string, string>> = { plan: "plan_approval" };

/** What a session of the sample waits on, or how it failed. */
function asked(session: Session): Given | undefined {
  const { lang } = useStore.getState();
  const attention = attentionOf(session);
  if (attention !== "needs_you" && attention !== "error") return undefined;
  const { pending } = transcriptOf(session, lang);
  const base = { session: session.id, title: session.title, at: session.since, seen: false };
  if (attention === "error") return { ...base, id: `${session.id}/end`, kind: "error", request: session.since, waits: false };
  const preview = !pending ? undefined : pending.kind === "permission" ? pending.command : pending.kind === "question" ? pending.questions[0]?.question : pending.title;
  const kind = pending?.kind ?? "question";
  return { ...base, id: `${session.id}/card`, kind: "pending", request: session.since, card: CARDS[kind] ?? kind, waits: true, ...(preview && { preview }) };
}

/** What each entry came to: its version, and where it was put; by entry id and request. */
let marks = new Map<string, { version: number; state: Moved["to"]; seen: boolean }>();
const markKey = (entry: Pick<Matter, "id" | "request">) => `${entry.id} ${entry.request}`;

export function sampleEntries(): Matter[] {
  const { snap, dataset, lang } = useStore.getState();
  const card = sampleCard(lang);
  const scenario = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("card");
  const known = new Set([...snap.sessions, ...snap.archived].map((s) => s.id));
  const waiting = conversationsOf(snap).sessions.flatMap((session) => asked(session) ?? []);
  const given = GIVEN[lang][dataset].filter((entry) => entry.session === undefined || known.has(entry.session));
  const history = eventDemo() ? (usePluginSample.getState().kept.mail?.events ?? []) : [];
  const events = history.flatMap((e, index) =>
    e.entry && history.findIndex((x) => x.entry === e.entry) === index ? [sampleMatter(e, sampleCard(lang).plugin, history.filter((x) => x.entry === e.entry).length, "studio")] : [],
  );
  return [...waiting, ...given, ...events].flatMap((entry) => {
    const mark = marks.get(markKey(entry));
    if (mark?.state === "done") return [];
    const domain = entry.card === "plugin_event" ? "studio" : ((entry.session === undefined ? undefined : domainOfSession(snap, entry.session)) ?? snap.domains[0]?.id ?? "");
    return [
      {
        ...entry,
        ...(entry.card === "plugin" && {
          plugin: "mail",
          pluginName: [sampleCard(lang).plugin, "account" in card ? card.account : undefined].filter(Boolean).join(" · "),
          ...(scenario !== "choice" && { pluginIcon: scenario === "fallback" ? "memory" : "mail" }),
          preview: sampleCard(lang).title,
        }),
        domain,
        version: mark?.version ?? 1,
        state: mark?.state ?? entry.state ?? "open",
        seen: mark?.seen ?? entry.seen,
      },
    ];
  });
}

let show = (_: readonly Matter[]): void => undefined;

/** Hands over the entries now and whenever the sample changes. */
export function watchSample(to: (entries: readonly Matter[]) => void): void {
  show = to;
  usePluginSample.subscribe(() => to(sampleEntries()));
  useStore.subscribe((s, prev) => {
    if (s.dataset !== prev.dataset || s.lang !== prev.lang) marks = new Map();
    if (s.snap !== prev.snap || s.dataset !== prev.dataset) to(sampleEntries());
  });
}

function mark(entry: Matter, change: Partial<{ state: Moved["to"]; seen: boolean }>): void {
  const now = marks.get(markKey(entry)) ?? { version: entry.version, state: entry.state, seen: entry.seen };
  marks.set(markKey(entry), { ...now, ...change, version: now.version + 1 });
  show(sampleEntries());
}

export function moveSample(entry: Matter, state: Moved["to"], through?: string): void {
  const part = through === undefined || through === entry.request ? undefined : { ...entry, id: splitEntry("mail", entry.id, through), request: through };
  mark(part ?? entry, { state });
}
/** Once looked at, what ended leaves Unread; the rest stays and looks like it. */
export const seeSample = (entry: Matter) => mark(entry, { seen: true, ...(tabOf(entry) === "unread" && { state: "done" }) });
