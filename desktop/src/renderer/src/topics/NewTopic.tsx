import { useEffect, useState } from "react";
import { TitleBar } from "../detail/Detail";
import { drafts, moveDraft, newDraftKey } from "../detail/drafts";
import { NewSessionPage } from "../detail/NewSessionPage";
import { startAgent, written } from "../detail/new-session";
import { useT } from "../i18n";
import { lastLooked } from "../new-from";
import { deviceTarget, onlyDomain, type Snapshot, type TopicRepo } from "../shared";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import { nameFrom } from "../tasks/outcome";
import { nameOfNew, useNewTopic } from "./edit";
import { useTopicsSnapshot } from "./use-topics";

/** What the new-session page asks of the page that starts a topic. */
export interface StartingTopic {
  /** Where its message is written: apart from the new-session page's own draft in that domain. */
  readonly draft: string;
  readonly repos?: TopicRepo[];
  readonly name: string;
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

/** The domain in which such a page was left with something written. */
export const leftIn = (snap: Snapshot) => snap.domains.find((d) => written(draftOf(d.id)))?.id;

/**
 * Where a topic is started (topics §4): the new-session page, under the topic's name; the first message makes the topic
 * and its main session. The dialog that comes before it (TopicForm.tsx) has the sessions that are there.
 */
export function NewTopic({ last }: { last: string | null }) {
  const t = useT();
  const shown = useTopicsSnapshot();
  const repos = useNewTopic((s) => s.repos);
  const name = useNewTopic((s) => s.name);
  const limited = domainOf(shown, repos[0]?.device);
  const snap = limited ? onlyDomain(shown, limited) : shown;
  const [at, setAt] = useState(() => startsIn(snap, last));
  const [making, setMaking] = useState<string | null>(null);
  // The filter may take the page's domain away.
  const domain = limited ?? snap.domains.find((d) => d.id === at.domain)?.id ?? snap.domains[0]?.id ?? "";
  useEffect(() => useNewTopic.setState({ first: nameFrom(drafts.get(draftOf(domain)) ?? "") }), [domain]);
  const starting: StartingTopic = {
    draft: draftOf(domain),
    name,
    ...(snap.domains.some((d) => d.id === domain && d.topicRepos) && { repos: limited ? repos : [] }),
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
      if (made) useNewTopic.setState({ name: "", first: "", repos: [] });
      else setMaking(null);
    },
  };
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      <TitleBar>
        <Name making={making} />
      </TitleBar>
      <NewSessionPage key={domain} from={at.domain === domain ? at.from : null} domain={domain} starting={starting} />
    </main>
  );
}

/** The domain where something is written still; else that of the session last looked at, or the one the window works in. */
function startsIn(snap: Snapshot, last: string | null): { domain: string | undefined; from: NewFrom | null } {
  const { domain: working, cursor } = useStore.getState();
  const looked = last ?? lastLooked(cursor);
  return { domain: leftIn(snap) ?? domainOf(snap, snap.sessions.find((s) => s.id === looked)?.machine) ?? working ?? undefined, from: null };
}

/** What the topic is going to be called: the name given in the dialog, else the first words of the message as they are written. */
function Name({ making }: { making: string | null }) {
  const t = useT();
  const given = useNewTopic((s) => s.name.trim() || s.first);
  return <span className="min-w-0 flex-1 truncate px-1 text-base font-semibold text-text">{making ?? (given || t("topics.new"))}</span>;
}
