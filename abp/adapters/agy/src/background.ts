import { type BackgroundTask, type JsonObject, tryTimestampFromMillis } from "@agent-bridge/protocol";
import { commandResult, num, str } from "./records.js";

/** Timers and minute intervals have an unambiguous next tick. Do not invent a time zone for calendar expressions. */
export function schedule(args: JsonObject, created: string): Partial<BackgroundTask> {
  const cron = str(args.CronExpression);
  const prompt = str(args.Prompt);
  const start = Date.parse(created);
  const seconds = num(args.DurationSeconds);
  const interval = /^\*(?:\/(\d+))? \* \* \* \*$/.exec(cron ?? "");
  let next: number | undefined;
  if (!cron && seconds !== undefined) next = start + seconds * 1000;
  if (interval) {
    const minutes = Number(interval[1] ?? 1);
    if (minutes > 0 && minutes <= 60) {
      const hour = Math.floor(start / 3600000) * 3600000;
      const step = minutes * 60000;
      next = hour + Math.min(3600000, (Math.floor((start - hour) / step) + 1) * step);
    }
  }
  const nextFire = tryTimestampFromMillis(next);
  return { mode: cron ? "cron" : "once", cron, prompt, ...(nextFire && { next_fire_at: nextFire }) };
}

/** PostToolUse has the result first. A later system message carries the same result and the task log location. */
export function taskResult(text: string) {
  const body = text
    .replace(/^Task id "[^"]+" (?:finished|was cancell?ed) with result:\s*\n/, "")
    .replace(/^The tool's output was truncated due to being too long\.[^\n]*\n\nHere is a preview with the middle of the output truncated:\n/, "")
    .replace(/\n+Log: file:\/\/[^\n]+\s*$/, "")
    .trim();
  const elapsed = /^Duration: (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?\s*/.exec(body);
  const duration = elapsed && Math.round((Number(elapsed[1] ?? 0) * 3600 + Number(elapsed[2] ?? 0) * 60 + Number(elapsed[3] ?? 0)) * 1000);
  const result = commandResult(body.slice(elapsed?.[0].length ?? 0));
  const cancelled = /^(?:Task "[^"]+" cancelled\.|Tool execution was cancell?ed|(?:Cron schedule|Timer) cancell?ed\b)/.test(body.slice(elapsed?.[0].length ?? 0));
  const output = result?.output;
  const detail: Partial<BackgroundTask> = {
    ...(duration !== null && Number.isSafeInteger(duration) && { duration_ms: duration }),
    exit_code: result?.exit_code,
    last_line: output?.trimEnd().split("\n").at(-1),
  };
  return { result, cancelled, detail };
}

/** Native task ids pair the conversation with the step that started the work. */
export function nativeTask(id: string) {
  const match = /^(.+)\/task-(\d+)$/.exec(id);
  if (!match) return;
  const step = Number(match[2]);
  if (Number.isSafeInteger(step)) return { conversation: match[1]!, step };
}
