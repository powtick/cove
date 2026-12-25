import { Folder, Monitor, Paperclip, Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { agentIdOf } from "../../../shared/agents";
import { sampleLaunchMode, sampleModeLabel, sampleModes } from "../data/sample-modes";
import { ModelPicker } from "../detail/Choices";
import { defaultAgent, startAgent, useAgentsOn } from "../detail/new-session";
import { useT } from "../i18n";
import { AgentMark, Logo } from "../marks/AgentMark";
import { PageBar } from "../nav/PageBar";
import { lastModel, rememberModel } from "../settings/last-model";
import { useSettings } from "../settings/store";
import {
  attentionOf,
  canAttachFiles,
  canSendEmpty,
  choiceIn,
  connectionOf,
  defaultTaskFolder,
  describeRule,
  deviceMenu,
  EVERY,
  hasModel,
  modelFields,
  modelLabel,
  nextRuns,
  parseCron,
  type Rule,
  runTime,
  scopeOf,
  type Task,
  type TaskAction,
  taskFolderKey,
  taskFolders,
  writesCommands,
} from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { Button, Section, Segmented, Select, Switch, TextArea, TextField } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { useTasks } from "./store";

const KINDS = ["daily", "weekdays", "weekly", "every", "once", "cron"] as const;
const ZONES = ["Asia/Shanghai", "UTC", "Europe/London", "America/New_York", "America/Los_Angeles"];

const INTERVALS = [...EVERY.minute.map((n) => `minute:${n}`), ...EVERY.hour.map((n) => `hour:${n}`)];
/** Monday first, as the week reads in both languages here. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** A rule of another kind that keeps what it can (the clock time) from the one before. */
function switchKind(rule: Rule, kind: Rule["kind"]): Rule {
  const time = "time" in rule ? rule.time : "09:00";
  switch (kind) {
    case "daily":
    case "weekdays":
      return { kind, time };
    case "weekly":
      return { kind, days: [1], time };
    case "every":
      return { kind, n: 1, unit: "hour" };
    case "once":
      return { kind, at: "2026-12-08T01:00:00Z" };
    case "cron":
      return { kind, expr: "0 9 * * 1-5" };
  }
}

/** Splits a `once` instant into the date and clock in the task's zone, and puts them back. */
function zonedParts(iso: string, tz: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(
    Date.parse(iso),
  );
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

function fromZoned(date: string, time: string, tz: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wall)) return "";
  const back = zonedParts(new Date(wall).toISOString(), tz);
  const shift = Date.parse(`${back.date}T${back.time}:00Z`) - wall;
  return new Date(wall - shift).toISOString();
}

/**
 * New or edited scheduled task (addition 7, item 1): name, when (with the sentence and the next three runs
 * as you type), and what it does. A new one goes in the filtered domain, else the current one (no domain to pick, modules §2). Save at the top right; leaving with changes asks once in the window's confirmation (states.md §6).
 */
export function TaskForm() {
  const t = useT();
  const s = useStore();
  const ts = useTasks.getState();
  const editingId = useTasks((st) => st.form?.id ?? null);
  const original = useTasks((st) => st.tasks.find((x) => x.id === editingId));
  const [initial] = useState<Task>(() => original ?? blank(scopeOf(s.snap.domains, s.scope) ?? s.domain ?? s.snap.domains[0]?.id ?? "", s.snap));
  const [draft, setDraft] = useState(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const upcoming = nextRuns(draft.rule, draft.tz, s.snap.now, 3);
  const ruleOk = draft.rule.kind === "cron" ? parseCron(draft.rule.expr) !== null : draft.rule.kind === "once" ? upcoming.length > 0 : true;
  const a = draft.action.kind === "new" ? resolveModel(draft.action, draft.domain) : draft.action;
  const actionOk = a.kind === "send" ? a.session !== "" && a.prompt.trim() !== "" : a.worktree_id !== "" && (canSendEmpty(a.agent) || a.prompt.trim() !== "");
  const valid = draft.name.trim() !== "" && ruleOk && actionOk;
  const set = (patch: Partial<Task>) => setDraft((d) => ({ ...d, ...patch }));
  const setRule = (rule: Rule) => set({ rule });
  const setAction = (action: TaskAction) => set({ action });
  const save = () => {
    if (!valid) return;
    if (!original) {
      const taken = new Set(useTasks.getState().tasks.map((x) => x.id));
      let n = taken.size + 1;
      while (taken.has(`t${n}`)) n += 1;
      ts.save({ ...draft, action: a, id: `t${n}`, name: draft.name.trim() });
    } else ts.save({ ...draft, action: a, name: draft.name.trim() });
  };
  const cancel = () => {
    if (!dirty) return ts.closeForm();
    useConfirm.getState().open({
      title: t("tasks.discardAsk"),
      body: t("tasks.discardLost"),
      action: t("tasks.discardOk"),
      run: () => {
        useTasks.getState().closeForm();
        return undefined;
      },
    });
  };
  const domainMachines = s.snap.machines.filter((m) => m.domain === draft.domain);
  const liveSessions = s.snap.sessions.filter((x) => domainMachines.some((m) => m.id === x.machine));

  return (
    <>
      <PageBar>
        <h1 className="m-0 min-w-0 flex-1 truncate text-title text-text">{original ? original.name : t("tasks.new")}</h1>
        <Button tone="ghost" onClick={cancel}>
          {t("tasks.cancel")}
        </Button>
        <Button tone="primary" disabled={!valid} onClick={save}>
          {t("tasks.save")}
        </Button>
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3">
        <div className="mx-auto flex max-w-page flex-col gap-3">
          <Section>
            <Field label={t("tasks.name")}>
              <TextField value={draft.name} onChange={(name) => set({ name })} label={t("tasks.name")} autoFocus={!original} />
            </Field>
          </Section>

          <Section title={t("tasks.when")}>
            <Field label={t("tasks.repeat")}>
              <Select label={t("tasks.repeat")} value={draft.rule.kind} options={KINDS} name={(k) => t(`tasks.kinds.${k}`)} onChange={(k) => setRule(switchKind(draft.rule, k))} />
            </Field>
            <RuleFields
              rule={draft.rule}
              tz={draft.tz}
              onChange={setRule}
              zone={<Select label={t("tasks.tz")} value={draft.tz} options={ZONES.includes(draft.tz) ? ZONES : [draft.tz, ...ZONES]} name={(z) => z} onChange={(tz) => set({ tz })} />}
            />
            <div className="flex flex-col gap-tight bg-fill px-2 py-1" aria-live="polite">
              <span className={`text-base ${ruleOk ? "text-text" : "text-err"}`}>{ruleOk ? describeRule(draft.rule, draft.tz, t, s.lang) : t("tasks.rule.invalid")}</span>
              {ruleOk && (
                <span className="flex flex-wrap gap-x-2 text-caption text-text2">
                  {upcoming.map((at) => (
                    <span key={at}>{runTime(at, draft.tz, s.lang)}</span>
                  ))}
                </span>
              )}
            </div>
          </Section>

          <Section
            title={t("tasks.what")}
            end={
              <Segmented
                label={t("tasks.what")}
                value={a.kind}
                options={["new", "send"] as const}
                name={(k) => (k === "new" ? t("tasks.newSession") : t("tasks.sendTo"))}
                onChange={(k) => {
                  if (k === a.kind) return;
                  if (k === "send") setAction({ kind: "send", session: liveSessions[0]?.id ?? "", prompt: a.prompt });
                  else setAction({ ...(blank(draft.domain, s.snap).action as Extract<TaskAction, { kind: "new" }>), prompt: a.prompt });
                }}
              />
            }
          >
            {a.kind === "send" ? (
              <>
                <Field label={t("tasks.session")}>
                  <Select
                    label={t("tasks.session")}
                    value={a.session}
                    options={liveSessions.map((x) => x.id)}
                    name={(id) => s.snap.sessions.find((x) => x.id === id)?.title ?? id}
                    icon={(id) => {
                      const x = s.snap.sessions.find((y) => y.id === id);
                      return x ? <AgentMark agent={x.agent} attention={attentionOf(x)} /> : null;
                    }}
                    onChange={(session) => setAction({ ...a, session })}
                  />
                </Field>
                <Field label={t("tasks.message")} wide>
                  <TextArea value={a.prompt} onChange={(prompt) => setAction({ ...a, prompt })} label={t("tasks.message")} />
                </Field>
              </>
            ) : (
              <NewSessionFields domain={draft.domain} action={a} machines={domainMachines.map((m) => m.id)} onChange={setAction} />
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

function blank(domain: string, snap: ReturnType<typeof useStore.getState>["snap"]): Task {
  const machine = snap.machines.find((m) => m.domain === domain && connectionOf(snap, m.id) === "online") ?? snap.machines.find((m) => m.domain === domain);
  const agent = startAgent(machine?.id ?? "", defaultAgent());
  return {
    id: "",
    domain,
    name: "",
    rule: { kind: "weekdays", time: "09:00" },
    tz: "Asia/Shanghai",
    paused: false,
    action: {
      kind: "new",
      agent,
      ...defaultTaskFolder(snap, machine?.id ?? ""),
      worktree: "folder",
      mode: sampleLaunchMode(agent),
      ...modelFields(choiceIn(deviceMenu(useSettings.getState().data, domain, machine?.id ?? "", agent), lastModel(agentIdOf(agent)) ?? {})),
      prompt: "",
      attachments: [],
    },
    created: { by: { kind: "you", device: "MacBook Pro" }, at: snap.now },
    runs: [],
  };
}

function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child (a menu button, a field, a switch)
    <label className={`flex min-h-option gap-2 px-2 ${wide ? "flex-col gap-1 py-1" : "items-center py-tight"}`}>
      <span className="w-label shrink-0 text-base text-text narrow:w-auto narrow:max-w-label">{label}</span>
      <span className={`flex min-w-0 flex-1 items-center gap-1 ${wide ? "" : "justify-end"}`}>{children}</span>
    </label>
  );
}

/**
 * The fields of the chosen repeat. The time zone goes on the time's row (09:00 Asia/Shanghai), so
 * the whole “Time” section stays short enough to show first message on the first screen; every-N has none.
 */
function RuleFields({ rule, tz, zone, onChange }: { rule: Rule; tz: string; zone: ReactNode; onChange: (rule: Rule) => void }) {
  const t = useT();
  switch (rule.kind) {
    case "daily":
    case "weekdays":
      return (
        <Field label={t("tasks.at")}>
          <TimeInput value={rule.time} onChange={(time) => onChange({ ...rule, time })} label={t("tasks.at")} />
          {zone}
        </Field>
      );
    case "weekly":
      return (
        <>
          <Field label={t("tasks.days")}>
            {/* biome-ignore lint/a11y/useSemanticElements: seven toggles in a row */}
            <div role="group" aria-label={t("tasks.days")} className="flex gap-tight">
              {WEEK.map((d) => {
                const on = rule.days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onChange({ ...rule, days: on ? rule.days.filter((x) => x !== d) : [...rule.days, d] })}
                    className={`flex size-hit items-center justify-center rounded-pill text-caption outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${on ? "bg-accent text-on-accent" : "bg-fill text-text2 hover:text-text"}`}
                  >
                    {t(`tasks.day.${d}`)}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label={t("tasks.at")}>
            <TimeInput value={rule.time} onChange={(time) => onChange({ ...rule, time })} label={t("tasks.at")} />
            {zone}
          </Field>
        </>
      );
    case "every":
      return (
        <Field label={t("tasks.every")}>
          <Select
            label={t("tasks.every")}
            value={`${rule.unit}:${rule.n}`}
            options={INTERVALS}
            name={(v) => {
              const [unit, n] = v.split(":");
              return t(`tasks.unit.${unit}`, { n: Number(n) });
            }}
            onChange={(v) => {
              const [unit, n] = v.split(":");
              onChange({ kind: "every", unit: unit === "minute" ? "minute" : "hour", n: Number(n) });
            }}
          />
        </Field>
      );
    case "once": {
      const { date, time } = zonedParts(rule.at, tz);
      return (
        <>
          <Field label={t("tasks.date")}>
            <input
              type="date"
              value={date}
              aria-label={t("tasks.date")}
              onChange={(e) => onChange({ kind: "once", at: fromZoned(e.target.value, time, tz) })}
              className="date-input h-field rounded-item bg-fill px-1 text-base text-text inset-ring inset-ring-hair outline-none focus:inset-ring-ring"
            />
          </Field>
          <Field label={t("tasks.at")}>
            <TimeInput value={time} onChange={(v) => onChange({ kind: "once", at: fromZoned(date, v, tz) })} label={t("tasks.at")} />
            {zone}
          </Field>
        </>
      );
    }
    case "cron":
      return (
        <>
          <Field label={t("tasks.cron")}>
            <TextField value={rule.expr} onChange={(expr) => onChange({ kind: "cron", expr })} label={t("tasks.cron")} mono />
          </Field>
          <Field label={t("tasks.tz")}>{zone}</Field>
        </>
      );
  }
}

/** A 24-hour clock typed as HH:MM (the same in every locale); it takes effect once it reads as a time. */
function TimeInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <PatternInput value={value} pattern={/^([01]?\d|2[0-3]):[0-5]\d$/} onChange={(v) => onChange(v.padStart(5, "0"))} label={label} />;
}

/** A field that keeps what you type and passes it on only when it matches. */
function PatternInput({ value, pattern, onChange, label }: { value: string; pattern: RegExp; onChange: (v: string) => void; label: string }) {
  const [text, setText] = useState(value);
  const ok = pattern.test(text);
  return (
    <input
      type="text"
      value={text}
      aria-label={label}
      aria-invalid={!ok}
      spellCheck={false}
      onChange={(e) => {
        setText(e.target.value);
        if (pattern.test(e.target.value)) onChange(e.target.value);
      }}
      className={`h-field w-time max-w-full rounded-item bg-fill px-1 text-right text-base inset-ring inset-ring-hair outline-none focus:inset-ring-ring ${ok ? "text-text" : "text-err"}`}
    />
  );
}

type NewAction = Extract<TaskAction, { kind: "new" }>;
function resolveModel(action: NewAction, domain: string, reset = false): NewAction {
  const { service, model, effort, ...base } = action;
  const groups = deviceMenu(useSettings.getState().data, domain, base.machine, base.agent);
  const preferred = reset || !model ? lastModel(agentIdOf(base.agent)) : { service, model, effort };
  return { ...base, ...modelFields(choiceIn(groups, preferred ?? {})) };
}

function NewSessionFields({ domain, action, machines, onChange }: { domain: string; action: NewAction; machines: string[]; onChange: (a: NewAction) => void }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const mono = useStore((s) => s.marks === "mono");
  const a = action;
  const data = useSettings((s) => s.data);
  const groups = deviceMenu(data, domain, a.machine, a.agent);
  const agents = useAgentsOn(a.machine);
  const folders = new Map(taskFolders(snap, a.machine).map((row) => [row.key, row]));
  const folderKey = taskFolderKey(a);
  const folderName = (key: string) => folders.get(key)?.label ?? (a.repo ? `${a.repo} · ${a.branch}` : "—");
  return (
    <>
      <Field label={t("detail.agent")}>
        <Select
          label={t("detail.agent")}
          value={a.agent}
          options={agents}
          name={(x) => t(`agent.${x}`)}
          icon={(x) => (
            <span className="flex size-mark">
              <Logo agent={x} mono={mono} />
            </span>
          )}
          onChange={(agent) => onChange(resolveModel({ ...a, agent, mode: sampleLaunchMode(agent) }, domain, true))}
        />
      </Field>
      <Field label={t("detail.machine")}>
        <Select
          label={t("detail.machine")}
          value={a.machine}
          options={machines}
          name={(id) => snap.machines.find((m) => m.id === id)?.name ?? id}
          icon={(id) => (connectionOf(snap, id) === "online" ? <Icon icon={Monitor} /> : <span className="dot" data-attention="offline" aria-hidden="true" />)}
          onChange={(machine) => {
            if (machine === a.machine) return;
            const agent = startAgent(machine);
            onChange(resolveModel({ ...a, agent, mode: sampleLaunchMode(agent), ...defaultTaskFolder(snap, machine) }, domain, true));
          }}
        />
      </Field>
      <Field label={t("detail.folder")}>
        {folders.size > 0 ? (
          <Select
            label={t("detail.folder")}
            value={folderKey}
            options={[...folders.keys()]}
            name={folderName}
            icon={() => <Icon icon={Folder} />}
            onChange={(key) => {
              const row = folders.get(key);
              if (row) onChange({ ...a, ...row.target });
            }}
          />
        ) : (
          <span className="text-text3">{folderName(folderKey)}</span>
        )}
      </Field>
      <Field label={t("tasks.worktreeNew")}>
        <Switch checked={a.worktree === "new"} onChange={(on) => onChange({ ...a, worktree: on ? "new" : "folder" })} label={t("tasks.worktreeNew")} />
      </Field>
      {hasModel(a.agent) && (
        <>
          <Field label={t("detail.mode")}>
            <Select
              label={t("detail.mode")}
              value={a.mode}
              options={sampleModes(a.agent).map((c) => c.value)}
              name={(m) => sampleModeLabel(a.agent, m)}
              onChange={(mode) => onChange({ ...a, mode })}
            />
          </Field>
          {a.model && (
            <Field label={t("detail.model")}>
              <ModelPicker
                groups={groups}
                choice={choiceIn(groups, a)}
                label={(service, name) => modelLabel(a.agent, service, name)}
                onChoose={(next) => {
                  rememberModel(agentIdOf(a.agent), next);
                  onChange(resolveModel(a, domain, true));
                }}
              />
            </Field>
          )}
        </>
      )}
      <Field label={writesCommands(a.agent) ? t("detail.runCommand") : t("tasks.firstMessage")} wide>
        <TextArea value={a.prompt} onChange={(prompt) => onChange({ ...a, prompt })} label={t("tasks.firstMessage")} />
        <span className="flex flex-wrap items-center gap-1">
          {a.attachments.map((f) => (
            <span key={f} className="flex h-tag max-w-full min-w-0 items-center gap-tight rounded-tag bg-fill2 px-1 text-caption text-text2">
              <Icon icon={Paperclip} className="size-icon-sm" />
              <MiddleText text={f} />
              <button
                type="button"
                aria-label={t("detail.withdraw")}
                onClick={() => onChange({ ...a, attachments: a.attachments.filter((x) => x !== f) })}
                className="flex text-text3 outline-none hover:text-text"
              >
                <Icon icon={X} className="size-icon-sm" />
              </button>
            </span>
          ))}
          {canAttachFiles(a.agent) && (
            <Button
              tone="ghost"
              icon={Plus}
              label={t("detail.attach")}
              onClick={() => {
                const name = ["notes.md", "screenshot.png", "checklist.md"].find((x) => !a.attachments.includes(x));
                if (name) onChange({ ...a, attachments: [...a.attachments, name] });
              }}
            />
          )}
        </span>
      </Field>
    </>
  );
}
