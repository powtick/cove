import { Clock, Flag, Play, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { runDetached } from "../../../shared/detached";
import { useOpsState } from "../data/ops-state";
import { SAVE_KEY } from "../data/tasks-web";
import { scoped } from "../data/view";
import { attached, drafts, type Picked, setAttachments, watchAttachments } from "../detail/drafts";
import { defaultAgent, startAgent } from "../detail/new-session";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { useModuleDomains } from "../nav/modules";
import { canAttachFiles, connectionOf, deviceTarget, folderAt, forModel, type NewAction, type Rule, type Snapshot, type Task, type TaskAction, writesCommands } from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { Button, Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Modal } from "../ui/Modal";
import { type TaskDraft, taskActions } from "./actions";
import { LaunchFields } from "./LaunchFields";
import { keptModel, startOf, type TaskLaunch } from "./launch";
import { nameFrom, sessionTo } from "./outcome";
import { Card, Field } from "./RuleFields";
import { isRule } from "./rule";
import { closeEditor, type Editing, useTasks } from "./store";
import { Stage } from "./TaskParts";
import { TriggerFields } from "./TriggerFields";
import { useTaskLaunch } from "./use-task-launch";
import { useNextRuns } from "./use-times";

/** What the dialog changes. The text and the files are the box's, kept as any draft's. */
export interface Draft {
  readonly name: string;
  readonly rule: Rule;
  readonly tz: string;
  readonly parallel: number;
  readonly full: Task["full"];
  readonly closes: boolean;
  readonly same: boolean;
  readonly quiet: boolean;
  readonly action: TaskAction;
}

const boxKey = (domain: string) => scoped(domain, SAVE_KEY);

/** A new session in the domain's first folder: on a device within reach, with the agent new sessions start with. */
function newAction(snap: Snapshot, domain: string): NewAction {
  const mine = snap.machines.filter((m) => m.domain === domain);
  const machine = (mine.find((m) => connectionOf(snap, m.id) === "online") ?? mine[0])?.id ?? "";
  return { kind: "new", agent: startAgent(machine, defaultAgent()), ...folderAt(snap, deviceTarget(snap, machine)), own: false, config: {}, prompt: "", attachments: [] };
}

function startWith({ domain, example }: Editing, task: Task | undefined, snap: Snapshot): Draft {
  if (task) return { ...task, quiet: task.quiet === true };
  const { name = "", rule = { kind: "weekdays", time: "09:00" }, prompt = "" } = example ?? {};
  return { name, rule, tz: snap.time_zone, parallel: 1, full: "queue", closes: false, same: false, quiet: false, action: { ...newAction(snap, domain), prompt } };
}

/** The dialog every way in opens (modules §2): “New”, an example, a part of an automation's page. */
export function TaskEditor() {
  const t = useT();
  const editing = useTasks((s) => s.editing);
  const dirty = useRef(false);
  const [onDirty] = useState(() => (on: boolean) => {
    dirty.current = on;
  });
  const close = () => {
    if (!dirty.current) return closeEditor();
    useConfirm.getState().open({ title: t("tasks.discardAsk"), body: t("tasks.discardLost"), action: t("tasks.discardOk"), run: closeEditor });
  };
  return (
    <Modal open={editing !== null} onClose={close} label={t(editing?.id ? "tasks.editTitle" : "tasks.new")} className="h-dialog-form-h max-h-full w-dialog-form max-w-full narrow:h-full narrow:w-full">
      {editing && <Body key={editing.id ?? "new"} editing={editing} onCancel={close} onDirty={onDirty} />}
    </Modal>
  );
}

function Body({ editing, onDirty, onCancel }: { editing: Editing; onDirty: (dirty: boolean) => void; onCancel: () => void }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const { domain } = editing;
  const key = boxKey(domain);
  // As it was when the dialog opened: a run that starts meanwhile changes the task, not what is being written.
  const [was] = useState(() => useTasks.getState().tasks.find((x) => x.id === editing.id));
  const [initial] = useState(() => {
    const start = startWith(editing, was, snap);
    drafts.set(key, start.action.prompt);
    setAttachments(key, filesOf(start.action, domain));
    useOpsState.getState().clearError(SAVE_KEY);
    useOpsState.getState().clearUnknown(SAVE_KEY);
    return { draft: start, files: attached.get(key) };
  });
  const [draft, setDraft] = useState(initial.draft);
  const [saving, setSaving] = useState(false);
  const files = useSyncExternalStore(watchAttachments, () => attached.get(key));
  const { action } = draft;
  // A command's terminal closes itself, and a session it only writes to is not its own to close.
  const opens = action.kind === "new" && !writesCommands(action.agent);
  const tells = useTold(domain);
  // Sending to a session keeps what a new one would start with, for going back.
  const [fresh, setFresh] = useState<NewAction>(() => (action.kind === "new" ? action : newAction(snap, domain)));
  const launch = keptModel(useTaskLaunch(fresh), fresh, was?.action);
  const times = useNextRuns(domain, draft.rule, draft.tz);
  const change = (to: Partial<Draft>) => {
    const next = { ...draft, ...to };
    setDraft(next);
    if (next.action.kind === "new") setFresh(next.action);
  };
  const dirty = JSON.stringify([draft, filesKey(files)]) !== JSON.stringify([initial.draft, filesKey(initial.files)]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const ready = isRule(draft.rule) && !times.invalid && canRun(draft.action, snap) && (launch.ready || was !== undefined) && !(files ?? []).some((f) => f.upload !== undefined || f.tooBig);
  const save = async () => {
    setSaving(true);
    const saved = await taskActions.save(toSave({ draft, was, domain, files: files ?? [], launch, unnamed: t("tasks.untitled") }));
    setSaving(false);
    if (saved) closeEditor();
  };
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 bg-canvas pt-2 pr-2 pl-3">
        <input
          value={draft.name}
          aria-label={t("tasks.name")}
          // design-lint: allow H13 (the name it gets when none is written, states §4)
          placeholder={nameFrom(action.prompt) || t("tasks.name")}
          spellCheck={false}
          onChange={(e) => change({ name: e.target.value })}
          className="h-field min-w-0 flex-1 bg-transparent text-title text-text outline-none placeholder:text-text3"
        />
        {snap.domains.length > 1 && <span className="shrink-0 px-1 text-base text-text2">{snap.domains.find((d) => d.id === domain)?.name}</span>}
        <IconButton icon={X} label={t("menu.close")} onClick={onCancel} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto bg-canvas px-3 pt-2 pb-3">
        <Stage icon={<Icon icon={Clock} />} title={t("tasks.trigger")}>
          <TriggerFields draft={draft} times={times} onChange={change} />
        </Stage>
        <Stage icon={<Icon icon={Play} />} title={t("tasks.what")} last={!opens && !tells}>
          <LaunchFields
            domain={domain}
            action={action}
            same={draft.same}
            written={was?.action}
            launch={launch}
            draftKey={key}
            autoFocus={editing.part === "action"}
            onChange={(next) => change({ action: next })}
            onSame={(same) => change({ same, action: action.kind === "new" ? action : { ...fresh, prompt: action.prompt, attachments: action.attachments } })}
          />
        </Stage>
        {(opens || tells) && (
          <Stage icon={<Icon icon={Flag} />} title={t("tasks.after")} last>
            <After draft={draft} tells={tells} opens={opens} onChange={change} />
          </Stage>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-1 border-t border-hair bg-canvas px-2 py-1">
        <OpsBanner opKey={SAVE_KEY} />
        <div className="flex justify-end gap-1">
          <Button tone="ghost" onClick={onCancel}>
            {t("tasks.cancel")}
          </Button>
          <Button tone="primary" disabled={!ready || saving} onClick={() => runDetached("task.save", save())}>
            {t(was ? "tasks.save" : "tasks.create")}
          </Button>
        </div>
      </div>
    </>
  );
}

/** What happens after a success: whether it tells of it, and whether the session it opened closes. */
function After({ draft, tells, opens, onChange }: { draft: Draft; tells: boolean; opens: boolean; onChange: (to: Partial<Draft>) => void }) {
  const t = useT();
  return (
    <Card>
      {tells && (
        <Field label={t("tasks.report")}>
          <Switch label={t("tasks.report")} checked={!draft.quiet} onChange={(on) => onChange({ quiet: !on })} />
        </Field>
      )}
      {opens && (
        <Field label={t("tasks.close")}>
          <Switch label={t("tasks.close")} checked={draft.closes} onChange={(closes) => onChange({ closes })} />
        </Field>
      )}
    </Card>
  );
}

/** Whether the domain has an inbox for a result to go to. */
function useTold(domain: string): boolean {
  const domains = useModuleDomains("inbox");
  return domains === null || domains.includes(domain);
}

/** What it says, and where it goes, is there. */
function canRun(action: TaskAction, snap: Snapshot): boolean {
  if (action.prompt.trim() === "") return false;
  return action.kind === "send" ? sessionTo(snap, action) !== undefined : action.project !== "";
}

/** Which files a box holds, and how each goes. */
const filesKey = (files: readonly Picked[] = []) => files.map((f) => [f.name, f.size, f.part && "ref" in f.part ? f.part.ref : f.ref, f.asFile === true]);

/** A saved message's files, as the box shows them: they are uploaded already. */
function filesOf(action: TaskAction, hubId: string): Picked[] {
  return action.attachments.map(({ name, ref, as }) => ({
    name,
    // Its size is not kept with the automation.
    size: 0,
    image: as === "image",
    ...(ref !== undefined && { hubId, ref, part: as === "image" ? { type: "image" as const, ref, name, mime: "" } : { type: "attachment" as const, ref, name } }),
  }));
}

function toSave({ draft, was, domain, files, launch, unnamed }: { draft: Draft; was: Task | undefined; domain: string; files: readonly Picked[]; launch: TaskLaunch; unnamed: string }): TaskDraft {
  const { action, rule, tz, parallel, full, closes, same, quiet } = draft;
  const name = draft.name.trim() || nameFrom(action.prompt) || unnamed;
  if (action.kind === "send") return { was, domain, name, rule, tz, parallel: 1, full, closes: false, same: false, quiet, action, files };
  const { service: _service, ...rest } = action;
  const set: NewAction = { ...rest, ...startOf(action, launch, was?.action) };
  const command = writesCommands(action.agent);
  return {
    was,
    domain,
    name,
    rule,
    tz,
    parallel,
    full,
    closes: closes && !command,
    same: same && !command,
    quiet,
    action: set,
    files: canAttachFiles(action.agent) ? forModel(files, launch.image) : [],
  };
}
