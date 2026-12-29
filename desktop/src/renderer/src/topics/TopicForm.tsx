import { Check, Search } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useOpsState } from "../data/ops-state";
import { AgentPill } from "../detail/Choices";
import { TargetChips } from "../detail/NewSessionTarget";
import { OpsBanner } from "../detail/OpsBanner";
import { WorkingLine } from "../detail/WorkingLine";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { useDomainsOn } from "../nav/modules";
import { attentionOf, connectionOf, type Session, type Snapshot, sessionTitle, takenAlong } from "../shared";
import { useStore } from "../store";
import { Button, Field, Segmented, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { canMakeTopic, closeTopicForm, FORM_OPS, makeTopic, useTopicForm } from "./edit";
import { useFresh } from "./use-fresh";

/**
 * Making a topic (topics §4): its name, and its main session, a new one or one that is there. It opens at once on the
 * conversation, nothing needs to be written first. On a session (“Make a Topic”) the same with both filled in.
 */
export function TopicForm() {
  const t = useT();
  const { open, from } = useTopicForm();
  const made = useRef(false);
  return (
    <Modal open={open} onClose={closeTopicForm} label={t(from ? "topics.make" : "topics.new")} className="h-fit w-dialog-browse" finalFocus={() => (made.current ? prompt() : undefined)}>
      <Form from={from} made={made} />
    </Modal>
  );
}

type How = "fresh" | "there";
const HOWS: readonly How[] = ["fresh", "there"];

/** The main session's box: a topic just made goes straight into its conversation. */
const prompt = () => document.querySelector<HTMLTextAreaElement>("main textarea:not(:disabled)");

function Form({ from, made }: { from: string | undefined; made: RefObject<boolean> }) {
  const t = useT();
  const snap = useShownSnapshot();
  const [name, setName] = useState(() => {
    const session = snap.sessions.find((s) => s.id === from);
    return session ? sessionTitle(session, t) : "";
  });
  const [how, setHow] = useState<How>(from ? "there" : "fresh");
  const [picked, setPicked] = useState(from);
  const [making, setMaking] = useState<"no" | "asked" | "made">("no");
  // Made, it closes once the hub's lists have the topic and the window has turned to it.
  const opening = useOpsState((s) => s.pendingOpen !== null);
  useEffect(() => {
    made.current = making === "made";
    if (making === "made" && !opening) closeTopicForm();
  }, [making, opening, made]);
  const busy = making !== "no";
  const fresh = useFresh(snap, FORM_OPS);
  const main = snap.sessions.find((s) => s.id === picked);
  const ready = !busy && name.trim() !== "" && (how === "fresh" ? fresh.ready : main !== undefined);
  const submit = () => {
    if (!ready) return;
    setMaking("asked");
    const answer = how === "fresh" ? fresh.make(name.trim()) : makeTopic(picked ?? "", name.trim());
    runDetached(
      "topic.make",
      answer.then(
        (ok) => setMaking(ok ? "made" : "no"),
        () => setMaking("no"),
      ),
    );
  };
  return (
    <div className="flex min-h-0 flex-col gap-2 p-2">
      <h2 className="m-0 px-1 text-title text-text">{t(from ? "topics.make" : "topics.new")}</h2>
      <div className="form-fields px-1">
        <Field last label={t("topics.name")}>
          <TextField autoFocus label={t("topics.name")} value={name} onChange={setName} onEnter={submit} />
        </Field>
      </div>
      <div className="flex h-field items-center gap-1 pl-1">
        <h3 className="m-0 flex-1 text-small font-normal text-text2">{t("topics.main")}</h3>
        {!from && <Segmented label={t("topics.main")} value={how} options={HOWS} name={(o) => t(`topics.${o}`)} onChange={setHow} />}
      </div>
      <div className="topic-main" data-one={from ? "" : undefined}>
        {from && main ? (
          <span className="topic-choice">
            <SessionLine snap={snap} session={main} />
          </span>
        ) : how === "fresh" ? (
          <div className="flex flex-col gap-tight p-1">
            <TargetChips snap={snap} target={fresh.target} locked={connectionOf(snap, fresh.target.machine) !== "online"} prompt={() => null} onDevice={fresh.setDevice} onTarget={fresh.setTarget} />
            <div className="flex flex-wrap items-center gap-tight px-1">
              <AgentPill agent={fresh.agent} agents={fresh.agents} onPick={fresh.setAgent} />
              {fresh.choices}
            </div>
            {fresh.reason && (
              <p role="status" className="m-0 px-2 text-small text-text2">
                {fresh.reason}
              </p>
            )}
          </div>
        ) : (
          <Existing snap={snap} picked={picked} onPick={setPicked} />
        )}
      </div>
      <OpsBanner opKey={FORM_OPS} />
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1 px-1">{busy && fresh.progress && <WorkingLine work={fresh.progress} />}</div>
        <Button tone="ghost" onClick={closeTopicForm}>
          {t("tasks.cancel")}
        </Button>
        <Button tone="primary" disabled={!ready} onClick={submit}>
          {t(from ? "topics.make" : "topics.create")}
        </Button>
      </div>
    </div>
  );
}

/** The shown domains that have topics: what a topic can be made on. */
function useShownSnapshot(): Snapshot {
  const snap = useStore((s) => s.snap);
  const domains = useDomainsOn("topics");
  return useMemo(() => {
    const shown = new Set(domains.map((d) => d.id));
    const machines = snap.machines.filter((m) => shown.has(m.domain));
    const on = new Set(machines.map((m) => m.id));
    const there = <T extends { machine: string }>(items: readonly T[]) => items.filter((it) => on.has(it.machine));
    return { ...snap, domains: snap.domains.filter((d) => shown.has(d.id)), machines, worktrees: there(snap.worktrees), sessions: there(snap.sessions), archived: there(snap.archived) };
  }, [snap, domains]);
}

/** The open conversations in no topic, the last active first; the field narrows them by title. */
function Existing({ snap, picked, onPick }: { snap: Snapshot; picked: string | undefined; onPick: (id: string) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const all = useMemo(() => snap.sessions.filter((s) => canMakeTopic(snap, s)).sort((a, b) => b.since.localeCompare(a.since)), [snap]);
  const found = all.filter((s) => sessionTitle(s, t).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <>
      <label className="flex h-option shrink-0 items-center gap-1 px-2 text-text3">
        <Icon icon={Search} />
        <input
          value={query}
          aria-label={t("topics.find")}
          // design-lint: allow H13 (a search field's name, as the session list's)
          placeholder={t("topics.find")}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          className="w-full min-w-0 bg-transparent text-base text-text outline-none placeholder:text-text3"
        />
      </label>
      <div role="radiogroup" aria-label={t("topics.there")} className="flex min-h-0 flex-col overflow-y-auto px-tight pb-tight">
        {found.map((session) => (
          // biome-ignore lint/a11y/useSemanticElements: a row that is one choice; a native radio cannot be the whole row.
          <button key={session.id} type="button" role="radio" aria-checked={session.id === picked} data-pick={session.id} onClick={() => onPick(session.id)} className="topic-choice">
            <SessionLine snap={snap} session={session} />
            <Icon icon={Check} className={session.id === picked ? "text-text" : "invisible"} />
          </button>
        ))}
        {found.length === 0 && query.trim() && <p className="m-0 px-1 py-tight text-base text-text3">{t("sidebar.noResults", { q: query.trim() })}</p>}
      </div>
    </>
  );
}

/** A session that can lead a topic: with what it brings along, else where it works. */
function SessionLine({ snap, session }: { snap: Snapshot; session: Session }) {
  const t = useT();
  const along = useMemo(() => takenAlong(snap, session.id).size - 1, [snap, session.id]);
  const device = snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine;
  return (
    <>
      <AgentMark agent={session.agent} attention={attentionOf(session)} />
      <span className="min-w-0 flex-1 truncate text-text">{sessionTitle(session, t)}</span>
      <span className="shrink-0 text-small text-text3">{along > 0 ? t("topics.with", { n: along }) : [device, session.repo].filter(Boolean).join(" · ")}</span>
    </>
  );
}
