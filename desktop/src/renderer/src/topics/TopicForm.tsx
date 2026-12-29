import { TOPIC_NAME_MAX_CHARS } from "@cove/backend/ops";
import { ChevronDown } from "lucide-react";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useOpsState } from "../data/ops-state";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { attentionOf, type Session, type Snapshot, sessionTitle, takenAlong } from "../shared";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Button, Field, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { canMakeTopic, closeTopicForm, FORM_OPS, makeTopic, useNewTopic, useTopicForm } from "./edit";
import { useTopicsSnapshot } from "./use-topics";

/**
 * Making a topic of a session that is there (topics §4): its name, and which session, from a menu or already the one
 * it was opened on (“Make a Topic”). Picking one puts its title in as the name. A new one starts on NewTopic.tsx.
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

/** The main session's box: a topic just made goes straight into its conversation. */
const prompt = () => document.querySelector<HTMLTextAreaElement>("main textarea:not(:disabled)");

function Form({ from, made }: { from: string | undefined; made: RefObject<boolean> }) {
  const t = useT();
  const snap = useTopicsSnapshot();
  const [picked, setPicked] = useState(from);
  const main = snap.sessions.find((s) => s.id === picked);
  const titleOf = (session: Session | undefined) => (session ? sessionTitle(session, t).slice(0, TOPIC_NAME_MAX_CHARS) : "");
  const title = titleOf(main);
  // What was written on the page that starts a topic comes along.
  const [name, setName] = useState(() => (from ? title : useNewTopic.getState().name));
  // The title put in as the name: that of the session picked next takes its place, a name the user wrote stays.
  const [filled, setFilled] = useState("");
  const pick = (id: string) => {
    setPicked(id);
    if (name.trim() && name !== filled) return;
    const next = titleOf(snap.sessions.find((s) => s.id === id));
    setFilled(next);
    setName(next);
  };
  const [making, setMaking] = useState<"no" | "asked" | "made">("no");
  // Made, it closes once the hub's lists have the topic and the window has turned to it.
  const opening = useOpsState((s) => s.pendingOpen !== null);
  useEffect(() => {
    made.current = making === "made";
    if (making === "made" && !opening) closeTopicForm();
  }, [making, opening, made]);
  const ready = making === "no" && main !== undefined;
  const submit = () => {
    if (!ready) return;
    setMaking("asked");
    runDetached(
      "topic.make",
      makeTopic(main.id, name.trim() || title).then(
        (ok) => {
          setMaking(ok ? "made" : "no");
          if (ok && !from) useNewTopic.setState({ name: "" });
        },
        () => setMaking("no"),
      ),
    );
  };
  return (
    <div className="flex min-h-0 flex-col gap-2 p-2">
      <h2 className="m-0 px-1 text-title text-text">{t(from ? "topics.make" : "topics.new")}</h2>
      <div className="form-fields px-1">
        <Field label={t("topics.name")}>
          {/* design-lint: allow H13 (the name it gets when none is written, states §4) */}
          <TextField autoFocus label={t("topics.name")} value={name} placeholder={title} maxLength={TOPIC_NAME_MAX_CHARS} onChange={setName} onEnter={submit} />
        </Field>
        <Field last label={t("topics.main")}>
          {from ? main && <SessionLine snap={snap} session={main} /> : <Existing snap={snap} picked={main} onPick={pick} />}
        </Field>
      </div>
      <OpsBanner opKey={FORM_OPS} />
      <div className="flex items-center justify-end gap-1">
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

/**
 * The open conversations in no topic, the last active first, in a menu. None moves while they go on working, so that a
 * click meets the row it was meant for; those started since follow at the end.
 */
function Existing({ snap, picked, onPick }: { snap: Snapshot; picked: Session | undefined; onPick: (id: string) => void }) {
  const t = useT();
  const [places] = useState(() => new Map([...snap.sessions].sort((a, b) => b.since.localeCompare(a.since)).map((s, i) => [s.id, i])));
  const place = (s: Session) => places.get(s.id) ?? places.size;
  const all = snap.sessions.filter((s) => canMakeTopic(snap, s)).sort((a, b) => place(a) - place(b));
  return (
    <DropMenu
      label={t("topics.main")}
      className="min-w-0 rounded-item"
      trigger={
        <span className="flex h-field min-w-0 items-center gap-1 rounded-item px-1 text-base text-text hover:bg-fill">
          {picked && <AgentMark agent={picked.agent} attention={attentionOf(picked)} />}
          <span className={`truncate ${picked ? "" : "text-text3"}`}>{picked ? sessionTitle(picked, t) : t("topics.pick")}</span>
          <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
        </span>
      }
      menu={all.map((session) => (
        <MenuItem
          key={session.id}
          checked={session.id === picked?.id}
          mark={<AgentMark agent={session.agent} attention={attentionOf(session)} />}
          end={<Place snap={snap} session={session} />}
          onClick={() => onPick(session.id)}
        >
          {sessionTitle(session, t)}
        </MenuItem>
      ))}
    />
  );
}

/** The session the dialog was opened on: with what it brings along, else where it works. */
function SessionLine({ snap, session }: { snap: Snapshot; session: Session }) {
  const t = useT();
  return (
    <span className="flex h-field min-w-0 flex-1 items-center gap-1 px-1 text-base">
      <AgentMark agent={session.agent} attention={attentionOf(session)} />
      <span className="min-w-0 flex-1 truncate text-text">{sessionTitle(session, t)}</span>
      <Place snap={snap} session={session} />
    </span>
  );
}

/** How many sessions come along with one, else where it works. */
function Place({ snap, session }: { snap: Snapshot; session: Session }) {
  const t = useT();
  const along = useMemo(() => takenAlong(snap, session.id).size - 1, [snap, session.id]);
  const device = snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine;
  return <span className="shrink-0 text-small text-text3">{along > 0 ? t("topics.with", { n: along }) : [device, session.repo].filter(Boolean).join(" · ")}</span>;
}
