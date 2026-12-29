import { type ReactNode, useId } from "react";
import { operationError } from "../data/messages";
import { useOpsState } from "../data/ops-state";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { besideOf } from "../panes";
import { attentionOf, nearTime, placeText, type Run, type Task } from "../shared";
import { useStore } from "../store";
import { ResultDot } from "../ui/Form";
import { lostText, outcomeText, sessionTo } from "./outcome";
import { useTasks } from "./store";

/** A time next to now, on this device's clock. */
export function useNearTime() {
  const t = useT();
  const now = useStore((s) => s.snap.now);
  const zone = useStore((s) => s.snap.time_zone);
  return (iso: string) => nearTime(iso, now, zone, t);
}

/** Who does it and where: the agent and its folder, or the session it writes to; in red once that is gone. */
export function Who({ task }: { task: Task }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const { action } = task;
  const lost = lostText(t, snap, action);
  const target = sessionTo(snap, action);
  const agent = action.kind === "new" ? action.agent : target?.agent;
  return (
    <>
      {agent && (
        <span className="flex shrink-0 items-center gap-tight">
          <AgentMark agent={agent} attention="working" />
          {action.kind === "new" && t(`agent.${agent}`)}
        </span>
      )}
      <span className={`min-w-0 truncate ${lost ? "text-err" : ""}`}>
        {lost ?? (action.kind === "new" ? placeText(snap, action) : t("tasks.sendTo", { session: target?.title || t("detail.untitled") }))}
      </span>
    </>
  );
}

/** Whether the session of a run under way needs an answer. */
export const useWaiting = (run: Run | undefined): boolean =>
  useStore((s) => {
    const session = run?.state === "running" ? s.snap.sessions.find((x) => x.id === run.session) : undefined;
    return session !== undefined && attentionOf(session) === "needs_you";
  });

/** The run whose session is in the drawer. Runs can share one session: it is the one pressed. */
export function useShownRun(): string | undefined {
  const pressed = useTasks((s) => s.pressed);
  const beside = useStore((s) => besideOf(s)?.id);
  return pressed && pressed.session === beside ? pressed.run : undefined;
}

/** What a run came to: the running mark, a failure in red, else what it said. */
export function Outcome({ run, wrap = false }: { run: Run; wrap?: boolean }) {
  const t = useT();
  const waiting = useWaiting(run);
  const { state } = run;
  const tone = state === "failed" ? "text-err" : state === "skipped" || state === "queued" || state === "stopped" ? "text-text3" : "text-text";
  return (
    <>
      {state === "running" && (
        <span className="flex size-spin shrink-0 items-center justify-center">{waiting ? <span className="dot" data-attention="needs_you" aria-hidden="true" /> : <ResultDot result="running" />}</span>
      )}
      <span className={`min-w-0 ${wrap ? "wrap-anywhere" : "truncate"} ${tone}`}>{outcomeText(t, run, waiting)}</span>
    </>
  );
}

/** Why the last thing asked of an automation did not happen, for its row. */
export function useTaskError(id: string): string | null {
  const t = useT();
  const error = useOpsState((s) => s.errors[id]);
  const unknown = useOpsState((s) => s.unknowns[id]);
  return error ? operationError(t, error) : unknown ? t("detail.resultUnknown") : null;
}

/** One of an automation's steps in the dialog, joined to the next by a line: what starts it, what it does. */
export function Stage({ icon, title, last = false, children }: { icon: ReactNode; title: string; last?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex gap-2 narrow:gap-0">
      <span aria-hidden="true" className="flex w-hit shrink-0 flex-col items-center narrow:hidden">
        <span className="flex size-hit shrink-0 items-center justify-center rounded-pill bg-fill2 text-text2">{icon}</span>
        {!last && <span className="w-px flex-1 bg-hair" />}
      </span>
      <div className={`flex min-w-0 flex-1 flex-col gap-1 ${last ? "" : "pb-3"}`}>
        <h2 id={id} className="m-0 flex min-h-hit items-center text-small font-semibold text-text2">
          {title}
        </h2>
        {children}
      </div>
    </section>
  );
}
