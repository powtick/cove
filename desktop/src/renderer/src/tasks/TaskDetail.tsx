import { ChevronRight, Copy, Ellipsis, Folder, type LucideIcon, Monitor, Paperclip, Pause, Play, Trash2 } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { sampleModeLabel } from "../data/sample-modes";
import { useT } from "../i18n";
import { AgentMark, Logo } from "../marks/AgentMark";
import { PageBar } from "../nav/PageBar";
import { type Actor, attentionOf, connectionOf, describeRule, hasModel, nextRuns, type Run, runTime, type Task, type Translate, taskModelLabel, writesCommands } from "../shared";
import { useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button, ResultDot } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { useTasks } from "./store";

/** A session's title by id, live or archived. */
function useSessionTitle() {
  const snap = useStore((s) => s.snap);
  return (id: string) => [...snap.sessions, ...snap.archived].find((x) => x.id === id)?.title ?? id;
}

/** Who created or changed it: you on a device, or the agent in a session (clickable), or an extension. */
export function ActorText({ by }: { by: Actor | { kind: "extension"; name: string } }) {
  const t = useT();
  const title = useSessionTitle();
  const open = useStore((s) => s.openSession);
  if (by.kind === "you") return <>{t("tasks.byYou", { device: by.device })}</>;
  if (by.kind === "extension") return <>{t("tasks.byExtension", { name: by.name })}</>;
  return (
    <button
      type="button"
      onClick={() => open(by.session)}
      className="min-w-0 truncate text-left text-text underline decoration-hair underline-offset-2 outline-none hover:decoration-text2 focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      {t("tasks.byAgent", { session: title(by.session) })}
    </button>
  );
}

/** Deleted cannot be undone: the window's confirmation says how many runs go with it (states.md §6). */
function askDeleteTask(t: Translate, task: Task): void {
  useConfirm.getState().open({
    title: t("tasks.deleteAsk", { name: task.name }),
    body: task.runs.length > 0 ? t("tasks.deleteRunsToo", { n: task.runs.length }) : t("tasks.deleteNoUndo"),
    action: t("tasks.delete"),
    run: () => {
      useTasks.getState().remove(task.id);
      return undefined;
    },
  });
}

/** The task: name, the actions in the bar, when it runs, what it does, who made it, and its runs. */
export function TaskDetail() {
  const t = useT();
  const tier = useStore((s) => s.tier);
  const lang = useStore((s) => s.lang);
  const now = useStore((s) => s.snap.now);
  const id = useTasks((s) => s.selected);
  const task = useTasks((s) => s.tasks.find((x) => x.id === s.selected));
  const ts = useTasks.getState();
  const lastRun = task?.runs[0]?.at;
  // On screen is seen: the rail's red dot for this task's failure goes out (modules §1).
  useEffect(() => {
    if (id && lastRun) useTasks.getState().markSeen(id);
  }, [id, lastRun]);
  if (!task || !id) return <PageBar back={tier === "narrow" ? ts.back : undefined} />;
  const upcoming = task.paused ? [] : nextRuns(task.rule, task.tz, now, 3);
  return (
    <>
      <PageBar back={tier === "narrow" ? ts.back : undefined}>
        <span className="flex-1" />
        <Button icon={Play} onClick={() => ts.run(task.id)}>
          {t("tasks.runNow")}
        </Button>
        <Button icon={task.paused ? Play : Pause} onClick={() => ts.setPaused(task.id, !task.paused)}>
          {task.paused ? t("tasks.resume") : t("tasks.pause")}
        </Button>
        <Button onClick={() => ts.edit(task.id)}>{t("tasks.edit")}</Button>
        <DropMenu
          label={t("detail.more")}
          align="end"
          className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
          trigger={<Icon icon={Ellipsis} />}
          menu={
            <>
              <MenuItem icon={Copy} onClick={() => ts.duplicate(task.id)}>
                {t("tasks.duplicate")}
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={Trash2} danger onClick={() => setTimeout(() => askDeleteTask(t, task), 0)}>
                {t("tasks.delete")}
              </MenuItem>
            </>
          }
        />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <div className="mx-auto flex max-w-page flex-col gap-3">
          <h1 className={`m-0 text-title text-text ${task.paused ? "text-text2" : ""}`}>{task.name}</h1>
          <dl className="props m-0 gap-x-3 gap-y-1 rounded-card bg-surface px-2 py-1 text-base shadow-raised">
            <Prop label={t("tasks.when")}>
              <span className="text-text">{describeRule(task.rule, task.tz, t, lang)}</span>
              {task.paused && <span className="text-text3">{t("tasks.paused")}</span>}
            </Prop>
            {upcoming.length > 0 && (
              <Prop label={t("tasks.upcoming")}>
                {upcoming.map((at) => (
                  <span key={at} className="text-text2">
                    {runTime(at, task.tz, lang)}
                  </span>
                ))}
              </Prop>
            )}
            <Prop label={t("tasks.what")}>
              <Action task={task} />
            </Prop>
            <Prop label={t("tasks.created")}>
              <span className="flex min-w-0 items-center gap-1 text-text2">
                <ActorText by={task.created.by} />
                <span className="text-text3">{runTime(task.created.at, task.tz, lang)}</span>
              </span>
            </Prop>
            {task.changed && (
              <Prop label={t("tasks.changed")}>
                <span className="flex min-w-0 items-center gap-1 text-text2">
                  <ActorText by={task.changed.by} />
                  <span className="text-text3">{runTime(task.changed.at, task.tz, lang)}</span>
                </span>
              </Prop>
            )}
          </dl>
          <Runs task={task} />
        </div>
      </div>
    </>
  );
}

function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="py-tight text-text3">{label}</dt>
      <dd className="m-0 flex min-w-0 flex-col gap-tight py-tight">{children}</dd>
    </>
  );
}

function Tag({ icon, text }: { icon?: LucideIcon; text: string }) {
  return (
    <span className="flex min-w-0 items-center gap-tight text-text2">
      {icon && <Icon icon={icon} className="size-icon-sm text-text3" />}
      <MiddleText text={text} />
    </span>
  );
}

/** What a run does: a new session (agent, machine, folder or a new worktree, mode, model, first message) or a message to a session. */
function Action({ task }: { task: Task }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const mono = useStore((s) => s.marks === "mono");
  const open = useStore((s) => s.openSession);
  const a = task.action;
  if (a.kind === "send") {
    const target = snap.sessions.find((x) => x.id === a.session) ?? snap.archived.find((x) => x.id === a.session);
    return (
      <>
        <span className="text-text2">{t("tasks.sendTo")}</span>
        {target && (
          <button
            type="button"
            onClick={() => open(target.id)}
            className="flex min-w-0 items-center gap-1 self-start rounded-item text-text outline-none hover:underline focus-visible:inset-ring focus-visible:inset-ring-ring"
          >
            <AgentMark agent={target.agent} attention={attentionOf(target)} />
            <span className="truncate">{target.title}</span>
          </button>
        )}
        <Message text={a.prompt} />
      </>
    );
  }
  const machine = snap.machines.find((m) => m.id === a.machine);
  const offline = connectionOf(snap, a.machine) !== "online";
  return (
    <>
      <span className="text-text2">{t("tasks.newSession")}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-tight">
        <span className="flex items-center gap-tight text-text">
          <span className="flex size-mark">
            <Logo agent={a.agent} mono={mono} />
          </span>
          {t(`agent.${a.agent}`)}
        </span>
        <span className="flex min-w-0 items-center gap-tight">
          {offline && <span className="dot" data-attention="offline" aria-hidden="true" />}
          <Tag icon={Monitor} text={machine?.name ?? a.machine} />
        </span>
        <Tag icon={Folder} text={a.worktree === "new" ? t("tasks.inWorktree", { repo: a.repo }) : a.repo} />
        {a.worktree === "folder" && <Tag text={a.branch} />}
      </span>
      {hasModel(a.agent) && (
        <span className="text-text2">
          {t("detail.mode")} {sampleModeLabel(a.agent, a.mode)}
          {a.model && (
            <>
              {" "}
              · {t("detail.model")} {taskModelLabel(a)}
            </>
          )}
        </span>
      )}
      <Message text={a.prompt} attachments={a.attachments} mono={writesCommands(a.agent)} />
    </>
  );
}

function Message({ text, attachments = [], mono = false }: { text: string; attachments?: string[]; mono?: boolean }) {
  return (
    <span className="mt-tight flex flex-col gap-1 rounded-card bg-fill px-2 py-1">
      <span className={`whitespace-pre-wrap text-text select-text ${mono ? "font-mono text-code" : "text-base"}`}>{text}</span>
      {attachments.length > 0 && (
        <span className="flex flex-wrap gap-1">
          {attachments.map((f) => (
            <span key={f} className="flex h-tag max-w-full min-w-0 items-center gap-tight rounded-tag bg-fill2 px-1 text-caption text-text2">
              <Icon icon={Paperclip} className="size-icon-sm" />
              <MiddleText text={f} />
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

/** Every run, newest first: when, how it went; a run with a session opens it. */
function Runs({ task }: { task: Task }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const open = useStore((s) => s.openSession);
  const title = useSessionTitle();
  const resultText = (r: Run) => (r.result === "failed" ? t("tasks.result.failed", { reason: r.reason ?? "" }) : t(`tasks.result.${r.result}`));
  return (
    <section aria-label={t("tasks.runs")} className="flex flex-col gap-1">
      <h2 className="m-0 px-1 text-small font-semibold text-text2">{t("tasks.runs")}</h2>
      {task.runs.length === 0 ? (
        <p className="m-0 px-1 text-base text-text3">{t("tasks.noRuns")}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col rounded-card bg-surface p-tight shadow-raised">
          {task.runs.map((r, i) => {
            const body = (
              <>
                <span className="flex size-spin shrink-0 items-center justify-center">
                  <ResultDot result={r.result} />
                </span>
                <span className="w-label shrink-0 text-text2">{runTime(r.at, task.tz, lang)}</span>
                <span className={`min-w-0 flex-1 truncate ${r.result === "failed" ? "text-err" : "text-text"}`} title={resultText(r)}>
                  {resultText(r)}
                </span>
                {r.session && (
                  <>
                    <span className="max-w-list min-w-0 truncate text-text3">{title(r.session)}</span>
                    <Icon icon={ChevronRight} className="size-icon-sm text-text3" />
                  </>
                )}
              </>
            );
            const cls = "flex h-row w-full items-center gap-1 rounded-row px-1 text-base";
            const session = r.session;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: two runs started in the same second share a time; runs only ever prepend.
              <li key={`${r.at}-${i}`}>
                {session ? (
                  <button type="button" onClick={() => open(session)} className={`${cls} text-left outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring`}>
                    {body}
                  </button>
                ) : (
                  <div className={cls}>{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
