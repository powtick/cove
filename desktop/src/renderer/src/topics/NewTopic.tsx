import { TOPIC_NAME_MAX_CHARS } from "@cove/backend/ops";
import { useEffect, useMemo, useState } from "react";
import { TitleBar } from "../detail/Detail";
import { drafts, moveDraft, newDraftKey } from "../detail/drafts";
import { NewSessionPage } from "../detail/NewSessionPage";
import { startAgent, written } from "../detail/new-session";
import { useT } from "../i18n";
import { lastLooked } from "../new-from";
import { deviceTarget, type Snapshot } from "../shared";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import { nameFrom } from "../tasks/outcome";
import { Button } from "../ui/Form";
import { askExisting, canMakeTopic, nameOfNew, useNewTopic } from "./edit";
import { useTopicsSnapshot } from "./use-topics";

/** What the new-session page asks of the page that starts a topic. */
export interface StartingTopic {
  /** Where its message is written: apart from the new-session page's own draft in that domain. */
  readonly draft: string;
  /** The session it starts at the place of. */
  readonly last: string | null;
  /** Every domain a topic can be in, with its devices. */
  readonly snap: Snapshot;
  /** A device of another domain: the page turns to that domain. */
  readonly onElsewhere: (machine: string) => void;
  readonly onText: (text: string) => void;
  /** The message is sent: the topic's name. */
  readonly begin: (text: string) => string;
  /** The topic was made, or what was written is back in the box. */
  readonly end: (made: boolean) => void;
}

const draftOf = (domain: string) => `${newDraftKey(domain)}:topic`;
const domainOf = (snap: Snapshot, machine: string | undefined) => snap.machines.find((m) => m.id === machine)?.domain;

/**
 * Where a topic is started (topics §4): the new-session page, with the topic's name at its top; the first message makes
 * the topic and its main session. A session that is there leads one from “Existing Session…”.
 */
export function NewTopic({ last }: { last: string | null }) {
  const t = useT();
  const snap = useTopicsSnapshot();
  const [at, setAt] = useState(() => startsIn(snap, last));
  const [making, setMaking] = useState<string | null>(null);
  // The filter may take the page's domain away.
  const domain = snap.domains.find((d) => d.id === at.domain)?.id ?? snap.domains[0]?.id ?? "";
  useEffect(() => useNewTopic.setState({ first: nameFrom(drafts.get(draftOf(domain)) ?? "") }), [domain]);
  const starting: StartingTopic = {
    draft: draftOf(domain),
    last,
    snap,
    onElsewhere: (machine) => {
      const next = domainOf(snap, machine);
      if (next === undefined) return;
      const { repo, project } = deviceTarget(snap, machine);
      moveDraft(draftOf(domain), draftOf(next));
      setAt({ domain: next, from: { kind: "project", machine, repo, ...(project === undefined ? {} : { project }), agent: startAgent(machine) } });
    },
    onText: (text) => useNewTopic.setState({ first: nameFrom(text) }),
    begin: (text) => {
      const name = nameOfNew(t, text);
      setMaking(name);
      return name;
    },
    end: (made) => {
      if (made) useNewTopic.setState({ name: "", first: "" });
      else setMaking(null);
    },
  };
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      <TitleBar end={making === null && <Existing snap={snap} />}>{making === null ? <Name /> : <span className="min-w-0 flex-1 truncate text-base font-semibold text-text">{making}</span>}</TitleBar>
      <NewSessionPage key={domain} from={at.domain === domain ? at.from : null} domain={domain} starting={starting} />
    </main>
  );
}

/** The domain where something is written still; else that of the session last looked at, or the one the window works in. */
function startsIn(snap: Snapshot, last: string | null): { domain: string | undefined; from: NewFrom | null } {
  const left = snap.domains.find((d) => written(draftOf(d.id)))?.id;
  const { domain: working, cursor } = useStore.getState();
  const looked = last ?? lastLooked(cursor);
  return { domain: left ?? domainOf(snap, snap.sessions.find((s) => s.id === looked)?.machine) ?? working ?? undefined, from: null };
}

/** The topic's name; left empty it takes the first words of the message, which it shows as they are written. */
function Name() {
  const t = useT();
  const name = useNewTopic((s) => s.name);
  const first = useNewTopic((s) => s.first);
  return (
    <span className="flex min-w-0 flex-1">
      <input
        value={name}
        aria-label={t("topics.name")}
        // design-lint: allow H13 (the name it gets when none is written, states §4)
        placeholder={first || t("topics.name")}
        maxLength={TOPIC_NAME_MAX_CHARS}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => useNewTopic.setState({ name: e.target.value })}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.currentTarget.closest("main")?.querySelector("textarea")?.focus();
        }}
        className="no-drag h-button w-full max-w-list rounded-item bg-fill px-1 text-base text-text outline-none placeholder:text-text3 focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
    </span>
  );
}

/** While there is a conversation that can lead a topic. */
function Existing({ snap }: { snap: Snapshot }) {
  const t = useT();
  const some = useMemo(() => snap.sessions.some((s) => canMakeTopic(snap, s)), [snap]);
  return some && <Button onClick={askExisting}>{t("topics.there")}</Button>;
}
