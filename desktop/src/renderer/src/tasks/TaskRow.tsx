import { useT } from "../i18n";
import { AgentMark, StatusMark } from "../marks/AgentMark";
import { type Attention, describeRule, shortRule, type Task } from "../shared";
import { useStore } from "../store";
import { RowActions, RowEnd } from "../topics/TopicRows";
import { useEventType } from "./EventFields";
import { lastRun, lostText, outcomeText, sessionTo } from "./outcome";
import { RunStrip } from "./RunStrip";
import { openTask } from "./store";
import { useTaskError, useWaiting } from "./TaskParts";

/** The mark at the end of its row, and its words: a run under way, one that waits for an answer, a failure nobody has looked at. */
function useStateOf(task: Task): { readonly mark: Attention; readonly text: string } | undefined {
  const t = useT();
  const run = lastRun(task);
  const waiting = useWaiting(run);
  if (!run || (run.state !== "running" && !task.failed)) return undefined;
  return { mark: run.state !== "running" ? "error" : waiting ? "needs_you" : "working", text: outcomeText(t, run, waiting) };
}

/** When it runs, or what is wrong with it: the last thing asked of it failed, what it works on is gone. */
function useWhen(task: Task): { readonly text: string; readonly wrong: boolean } {
  const t = useT();
  const local = useStore((s) => s.snap.time_zone);
  const lost = useStore((s) => lostText(t, s.snap, task.action));
  const catalog = useEventType(task.domain, task.event);
  const error = useTaskError(task.id) ?? (catalog.missing ? catalog.title : lost);
  if (error) return { text: error, wrong: true };
  if (task.paused) return { text: t("tasks.paused"), wrong: false };
  if (task.event) return { text: catalog.title, wrong: false };
  const short = shortRule(task.rule, t);
  return { text: task.rule.kind === "cron" && short === t("tasks.short.cron") ? describeRule(task.rule, task.tz, t, local) : short, wrong: false };
}

/**
 * One automation in the sidebar: its name with how it is going at the end, and under it when it runs and its last runs.
 * The whole row opens its page; a bar opens that run's session. `held`: its whole domain is paused.
 */
export function TaskRow({ task, held, selected }: { task: Task; held: boolean; selected: boolean }) {
  const t = useT();
  const agent = useStore((s) => (task.action.kind === "new" ? task.action.agent : sessionTo(s.snap, task.action)?.agent));
  const state = useStateOf(task);
  const when = useWhen(task);
  const quiet = task.paused || held;
  const label = t("nav.labelWith", { name: task.name, state: when.text });
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row with buttons and its own menu.
    <div role="listitem" data-task-row={task.id} data-paused={quiet ? "" : undefined} className={`group/row relative mx-1 flex rounded-row ${selected ? "bg-sel" : "hover:bg-fill"}`}>
      <button
        type="button"
        data-row=""
        aria-label={state ? t("nav.labelWith", { name: label, state: state.text }) : label}
        aria-current={selected ? "page" : undefined}
        onClick={() => openTask(task.id)}
        className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <span className="task-row pointer-events-none relative flex min-w-0 flex-1 items-start gap-1 px-1 text-base">
        {agent && <AgentMark agent={agent} attention={quiet ? "idle" : "working"} />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1">
            <span className={`task-name min-w-0 flex-1 truncate ${quiet && !selected ? "text-text2" : "text-text"}`}>{task.name}</span>
            <RowEnd>{state && <StatusMark attention={state.mark} />}</RowEnd>
          </span>
          <span className="flex items-center gap-1 text-caption">
            <span className={`task-when min-w-0 flex-1 truncate ${when.wrong ? "text-err" : "text-text3"}`}>{when.text}</span>
            {!when.wrong && <RunStrip task={task} next={quiet || task.event ? undefined : task.next} />}
          </span>
        </span>
      </span>
      <span className="topic-acts">
        <RowActions />
      </span>
    </div>
  );
}
