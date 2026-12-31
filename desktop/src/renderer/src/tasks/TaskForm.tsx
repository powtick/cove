import { Clock, Flag, Play } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import type { Picked } from "../detail/drafts";
import { defaultAgent, startAgent } from "../detail/new-session";
import { OpsBanner } from "../detail/OpsBanner";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { useModuleDomains } from "../nav/modules";
import { usePlugins } from "../plugins/api";
import { PluginIcon } from "../plugins/Parts";
import { canAttachFiles, connectionOf, deviceTarget, folderAt, forModel, isUsable, type NewAction, type Snapshot, type Task, type TaskAction, writesCommands } from "../shared";
import type { NewTask } from "../state";
import { useStore } from "../store";
import { Button, Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { type TaskDraft, taskActions } from "./actions";
import { AttachedEvent, useEventType } from "./EventFields";
import { LaunchFields } from "./LaunchFields";
import { keptModel, startOf, type TaskLaunch } from "./launch";
import { nameFrom } from "./outcome";
import { Card, Field } from "./RuleFields";
import { isRule } from "./rule";
import { leaveNew, openTask } from "./store";
import { Stage } from "./TaskParts";
import { TriggerFields } from "./TriggerFields";
import { useTaskLaunch } from "./use-task-launch";
import { useNextRuns } from "./use-times";
import { type Draft, draftOf, formKey, useWritten } from "./written";

/** A new session in the domain's first folder: on a device within reach, with the agent new sessions start with. */
function newAction(snap: Snapshot, domain: string, event = false): NewAction {
  const mine = snap.machines.filter((m) => m.domain === domain);
  const machine = (mine.find((m) => connectionOf(snap, m.id) === "online") ?? mine[0])?.id ?? "";
  const preferred = defaultAgent();
  return {
    kind: "new",
    agent: startAgent(machine, event && writesCommands(preferred) ? undefined : preferred),
    ...folderAt(snap, deviceTarget(snap, machine)),
    own: false,
    config: {},
    prompt: "",
    attachments: [],
  };
}

function startWith({ domain, example, event }: NewTask, snap: Snapshot): Draft {
  const { name = event?.name ?? "", rule = { kind: "weekdays", time: "09:00" }, prompt = event?.prompt ?? "" } = example ?? {};
  return {
    name,
    rule,
    ...(event && { event: { plugin: event.plugin, types: event.types } }),
    tz: snap.time_zone,
    parallel: 1,
    full: "queue",
    closes: false,
    same: false,
    quiet: false,
    action: { ...newAction(snap, domain, !!event), prompt },
  };
}

/**
 * An automation as a page (modules §2): its name, when it runs, what it does, what follows a success; every part is
 * changed where it stands. Once something was, “Cancel” and “Save” take the place of `actions` at the end of the name's
 * row, which stays while the steps scroll; a new one has “Cancel” and “Create” there. What was changed and not saved is
 * still there after another page. `menu`: at the very end of that row, `over`: under it, `children`: after the steps.
 */
export function TaskForm({ task, start, actions, menu, over, children }: { task?: Task; start: NewTask; actions?: ReactNode; menu?: ReactNode; over?: ReactNode; children?: ReactNode }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const { domain } = start;
  const [first] = useState(() => startWith(start, snap));
  const key = formKey(domain, task?.id);
  const { draft, changed, change, files, box, forget, keep } = useWritten(key, domain, task ? draftOf(task) : first, task?.version);
  const [saving, setSaving] = useState(false);
  const steps = useRef<HTMLDivElement>(null);
  useEffect(() => edgeFades(steps.current), []);
  const { action } = draft;
  const catalog = useEventType(domain, draft.event);
  // A command's terminal closes itself, and a session it only writes to is not its own to close.
  const opens = action.kind === "new" && !writesCommands(action.agent);
  const tells = useTold(domain);
  // Sending to a session keeps what a new one would start with, for going back.
  const [fresh, setFresh] = useState<NewAction>(() => newAction(snap, domain, true));
  const starts = action.kind === "new" ? action : fresh;
  const launch = keptModel(useTaskLaunch(starts), starts, task?.action);
  const times = useNextRuns(domain, draft.event ? undefined : draft.rule, draft.tz);
  const out = useStore((s) => !isUsable(s.snap, domain));
  const still = out || task?.paused === true;
  const act = (next: TaskAction) => {
    if (action.kind === "new") setFresh(action);
    // A session it writes to is one already: “the same one” is said of those it opens.
    change(next.kind === "send" ? { action: next, same: false } : { action: next });
  };
  const validTrigger = validWhen(draft, catalog, times.invalid);
  const validAction = canSave(draft, launch.ready || task !== undefined);
  const ready = !out && validTrigger && validAction && (!!draft.event || !!action.prompt.trim()) && !files.some((f) => f.upload !== undefined || f.tooBig);
  const save = async () => {
    setSaving(true);
    await taskActions.save({ ...toSave({ draft, was: task, domain, files, launch, unnamed: t("tasks.untitled") }), at: key }, (id) => {
      if (task) return keep();
      forget();
      openTask(id);
    });
    setSaving(false);
  };
  const cancel = () => {
    forget();
    if (!task) leaveNew();
  };
  return (
    <>
      <header className="task-head">
        <div className="task-column flex flex-col">
          <div className="task-title">
            <input
              value={draft.name}
              aria-label={t("tasks.name")}
              // biome-ignore lint/a11y/noAutofocus: a new one begins with its name.
              autoFocus={task === undefined}
              // design-lint: allow H13 (the name it gets when none is written, states §4)
              placeholder={nameFrom(action.prompt) || t("tasks.name")}
              spellCheck={false}
              onChange={(e) => change({ name: e.target.value })}
              className="h-field min-w-0 text-ellipsis bg-transparent text-h1 text-text outline-none placeholder:text-text3"
            />
            <div className="flex shrink-0 items-center gap-1">
              {changed || !task ? (
                <div data-task-save="" className="flex gap-1">
                  <Button tone="ghost" onClick={cancel}>
                    {t("tasks.cancel")}
                  </Button>
                  <Button tone="primary" disabled={!ready || saving} onClick={() => runDetached("task.save", save())}>
                    {t(task ? "tasks.save" : "tasks.create")}
                  </Button>
                </div>
              ) : (
                actions
              )}
              {menu}
            </div>
          </div>
          <div className="flex flex-col gap-1 not-empty:pb-2">
            <OpsBanner opKey={key} />
            {over}
          </div>
        </div>
      </header>
      <div ref={steps} className="task-scroll tree-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="task-column flex flex-col">
          <Stage icon={draft.event ? <EventLogo domain={start.domain} id={draft.event.plugin} /> : <Icon icon={Clock} />} title={t("tasks.trigger")}>
            <TriggerFields creating={!task} domain={domain} catalog={catalog} draft={draft} times={still ? { ...times, at: [] } : times} onChange={change} />
          </Stage>
          <Stage icon={<Icon icon={Play} />} title={t("tasks.what")} last={!opens && !tells && !children}>
            <LaunchFields
              key={box}
              domain={domain}
              action={action}
              same={draft.same}
              attachment={draft.event && <AttachedEvent domain={domain} catalog={catalog} />}
              launch={launch}
              draftKey={key}
              onChange={act}
              onSame={(same) => {
                change({ same, action: action.kind === "new" ? action : { ...fresh, prompt: action.prompt, attachments: action.attachments } });
              }}
            />
          </Stage>
          {(opens || tells) && (
            <Stage icon={<Icon icon={Flag} />} title={t("tasks.after")} last={!children}>
              <After draft={draft} tells={tells} opens={opens} onChange={change} />
            </Stage>
          )}
          {children}
        </div>
      </div>
    </>
  );
}

/** What follows a success: whether it comes into the inbox, and whether the session it opened closes. */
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

/** Whether the domain has an inbox, for a result to come into or stay out of. */
function useTold(domain: string): boolean {
  const domains = useModuleDomains("inbox");
  return domains === null || domains.includes(domain);
}

function validWhen(draft: Draft, catalog: ReturnType<typeof useEventType>, invalid: boolean) {
  return draft.event ? !!catalog.selected?.length && !catalog.missing : isRule(draft.rule) && !invalid;
}

function canSave({ action, event }: Draft, ready: boolean) {
  return action.kind === "send" ? !!action.session : !!action.project && ready && (!event || !writesCommands(action.agent));
}

interface Saving {
  readonly draft: Draft;
  readonly was: Task | undefined;
  readonly domain: string;
  readonly files: readonly Picked[];
  readonly launch: TaskLaunch;
  readonly unnamed: string;
}

function toSave({ draft, was, domain, files, launch, unnamed }: Saving): Omit<TaskDraft, "at"> {
  const { action, rule, event, tz, parallel, full, closes, same, quiet } = draft;
  const name = draft.name.trim() || nameFrom(action.prompt) || unnamed;
  if (action.kind === "send") return { was, domain, name, rule, event, tz, parallel: 1, full, closes: false, same: false, quiet, action, files };
  const { service: _service, ...rest } = action;
  const set: NewAction = { ...rest, ...startOf(action, launch, was?.action) };
  const command = writesCommands(action.agent);
  return {
    was,
    domain,
    name,
    rule,
    event,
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

function EventLogo({ domain, id }: { domain: string; id: string }) {
  const plugin = usePlugins(domain).find((p) => p.id === id);
  return <PluginIcon domain={domain} icon={plugin?.icon} inline />;
}
