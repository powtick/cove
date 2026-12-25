import { type Run, type Snapshot, type Task, type TaskAction, type Translate, targetOf } from "../shared";

/** Why a run did not end well. A launch can also fail with the name of an error there are no words for here. */
function reasonText(t: Translate, reason: string | undefined): string {
  const key = `tasks.reason.${reason ?? ""}`;
  const said = t(key);
  return said === key ? t("tasks.reason.launch_failed") : said;
}

/** What a run came to, in one sentence. `waiting`: its session needs an answer. */
export function outcomeText(t: Translate, run: Run, waiting = false): string {
  const { state, note, reason, exit } = run;
  switch (state) {
    case "running":
      return t(waiting ? "tasks.result.waiting" : "tasks.result.running");
    case "ok":
      return note ?? t("tasks.result.ok");
    case "skipped":
      return reason ? t("tasks.result.skippedWhy", { reason: reasonText(t, reason) }) : t("tasks.result.skipped");
    case "failed":
      if (reason === "command_failed" && exit !== undefined) return note ? t("tasks.result.exitNote", { n: exit, note }) : t("tasks.result.exit", { n: exit });
      return note ?? reasonText(t, reason);
    default:
      return t(`tasks.result.${state}`);
  }
}

/** The run a row tells about: the latest that started; a skipped one only while there is no other. */
export const lastRun = (task: Pick<Task, "runs">): Run | undefined => task.runs.find((r) => r.state !== "queued" && r.state !== "skipped") ?? task.runs.find((r) => r.state === "skipped");

/** The session an automation writes to, while it is open. */
export const sessionTo = (snap: Snapshot, action: TaskAction) => (action.kind === "send" ? snap.sessions.find((s) => s.id === action.session) : undefined);

/** What it works on is gone: the session was closed, or the folder is no longer there. */
export function lostText(t: Translate, snap: Snapshot, action: TaskAction): string | null {
  if (action.kind === "send") return sessionTo(snap, action) ? null : t("tasks.sessionGone");
  return targetOf(snap, action).repo ? null : t("tasks.folderGone");
}

/** The name of an automation left without one: the first words of what it does, as a session is named after its first message. */
export function nameFrom(prompt: string): string {
  const first = prompt.trim().split(/[\n;,\u3002\uff0c\uff1b]/)[0] ?? "";
  return [...first.trim()].slice(0, NAME_LENGTH).join("");
}
const NAME_LENGTH = 24;
