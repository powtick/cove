import { flat, type InputContext, type InputStrategy, lastIndex, menuCommand, menuKey, refuse, screenSteps, stopInTaskMenu, toPresses } from "@agent-bridge/adapter";
import type { BackgroundTask } from "@agent-bridge/protocol";

const VIEW_HINT = /enter to view/i;
const STOP_HINT = /\bx to stop/i;
const FOREGROUND_HINT = /\bf to foreground/i;
const BACK_HINT = /^← to go back\b/i;

function title(task: BackgroundTask): string {
  return flat((task.kind === "shell" ? task.command : task.description) ?? task.label ?? "");
}

function childDetail(lines: string[], name: string, type?: string): boolean {
  const footer = lastIndex(lines, (l) => BACK_HINT.test(l) && FOREGROUND_HINT.test(l));
  if (footer < 0) return false;
  const start = lastIndex(lines, (l, i) => i < footer && /^─{4,}$/.test(l));
  if (start < 0) return false;
  const [heading, meta] = lines.slice(start + 1, footer).filter(Boolean);
  return heading === name && (!type || meta?.startsWith(`${type} ·`) === true);
}

/** A stopped monitor can lose both its back and stop hints while the detail stays open. */
export function stoppedMonitorFooter(lines: readonly string[]): string | undefined {
  const footer = lines.findIndex((line) => /^\s*enter\/space to close · esc to close\s*$/i.test(line));
  if (footer < 0) return;
  const detail = lines.slice(0, footer).map(flat).filter(Boolean);
  const start = lastIndex(detail, (line) => /^─{4,}$/.test(line));
  return start >= 0 && detail[start + 2] === "monitor" && detail[start + 3] === "Status: stopped" ? lines[footer] : undefined;
}

function taskPanel(lines: string[]) {
  const footer = lines.find((line) => BACK_HINT.test(line) && /\b(?:esc|enter\/space) to close/i.test(line)) ?? stoppedMonitorFooter(lines);
  if (footer) return { kind: "detail", footer } as const;
  if (lines.includes("Background") && lines.some((line) => /esc to close/i.test(line) || VIEW_HINT.test(line))) return { kind: "list" } as const;
  return;
}

function blocked(lines: string[]): boolean {
  return lines.some((l) => /esc to stop/i.test(l) || l.includes("Message @") || STOP_HINT.test(l));
}

function taskRows(lines: string[]) {
  return lines.slice(lines.lastIndexOf("Background") + 1).flatMap((line) => {
    const match = /^(❯ )?[⏺●✔✖◯] (.+?) (running|done|stopped|failed)(?: · .*)?$/.exec(line);
    return match ? [{ selected: !!match[1], text: match[2]!, running: match[3] === "running" }] : [];
  });
}

export function stopTask(ctx: InputContext, request: { task: BackgroundTask } | { all: true }): InputStrategy {
  if (!("task" in request) || request.task.parent) return refuse("task_not_stoppable");
  const { task } = request;
  const state = ctx.session.state;
  const child = state.subagents?.find((c) => c.id === task.id);
  if (child && (child.parent || (child.depth ?? 1) > 1 || child.status !== "running")) return refuse("task_not_stoppable");
  // The picker includes nested work and lists all running ids newest first.
  const { background } = state;
  const ids = (background?.tasks ?? []).map((t) => t.id);
  if (ids.length > 1 && (background?.unordered || background?.incomplete)) return refuse("invalid_target");
  // A running child can appear in subagents before the first background snapshot.
  const childOnly = !!child && ids.length === 0;
  if (childOnly) ids.push(task.id);
  const position = [...ids].reverse().indexOf(task.id);
  return stopInTaskMenu(ids, position, {
    key: "x",
    tracksBackground: !childOnly,
    blocked,
    commandReady: (lines, draft) => draft === "/tasks" && lines.some((l) => l.startsWith("❯ /tasks View and manage")),
    view(lines) {
      const panel = taskPanel(lines);
      if (!panel) return;
      if (panel.kind === "list") return { rows: taskRows(lines), actionable: lines.some((l) => STOP_HINT.test(l) && VIEW_HINT.test(l)) };
      // A sole task opens automatically. Check its kind without reading the title or command.
      const { footer } = panel;
      const body = lines.slice(lastIndex(lines, (l) => /^─{4,}$/.test(l)) + 1).filter(Boolean);
      const kindMatches = task.kind === "subagent" ? FOREGROUND_HINT.test(footer) : body[1] === task.kind && body.includes("Status: running");
      const running = STOP_HINT.test(footer);
      return { rows: [{ selected: true, running, text: "" }], actionable: running && kindMatches };
    },
  });
}

/** A running child's Esc is an interrupt. Never use it to leave a view. */
export function messageChild(ctx: InputContext, { agent, text }: { agent: string; text: string }): InputStrategy {
  const state = ctx.session.state;
  const child = state.subagents?.find((c) => c.id === agent);
  if (!child) return refuse("unknown_subagent");
  const name = flat(child.name ?? "");
  const running = child.status === "running";
  const duplicate = state.background?.tasks?.some((t) => t.id !== agent && title(t) === name) || state.subagents?.some((c) => c.id !== agent && flat(c.name ?? "") === name);
  if (!name || duplicate || child.parent || (child.depth ?? 1) > 1) return refuse("invalid_target", "cannot identify a unique task");
  if (!text.trim() || /[\x00-\x08\x0b-\x1f]/.test(text)) return refuse("unexpected", "not a child message");
  let phase: "start" | "command" | "picker" | "detail" | "child" | "draft" | "receipt" = "start";
  let previous: number | undefined;
  let queue = 0;
  const press = (key: string) => ({ type: "keys" as const, keys: toPresses([key]) });
  return screenSteps((lines, obs) => {
    // Use the two footer columns as drawn. A prefix of a longer name is not a match.
    const footer = obs.screen?.lines.find((l) => {
      const row = /^\s*[⏺●] (\S+)\s{2,}(.+?)\s{2,}\S/.exec(l);
      return row && row[1] === child.type && flat(row[2]!) === name;
    });
    const input = lines[lastIndex(lines, (l) => l.startsWith("❯"))];
    const empty = !!footer && input === `❯ Message @${child.type}…`;
    const wrong = { type: "abort" as const, abort: { reason: "invalid_target", message: "task view or title changed" } };
    if (phase === "start") {
      if (empty) phase = "child";
      else {
        if (taskPanel(lines) || blocked(lines)) return wrong;
        phase = "command";
        return menuCommand(obs, "/tasks");
      }
    }
    if (phase === "command") {
      if (obs.screen_state?.input?.text !== "/tasks" || !lines.some((l) => l.startsWith("❯ /tasks View and manage"))) return;
      phase = "picker";
      return press("enter");
    }
    if (phase === "picker" || phase === "detail") {
      if (childDetail(lines, name, child.type)) {
        phase = "child";
        return press("f");
      }
      if (phase !== "picker" || taskPanel(lines)?.kind !== "list") return;
      const rows = taskRows(lines);
      const key = menuKey(
        rows.map((row) => ({ selected: row.selected, target: row.running === running && row.text === name })),
        "enter",
      );
      if (!key) return wrong;
      const selected = rows.findIndex((row) => row.selected);
      if (previous === selected) return;
      previous = selected;
      if (key === "enter") phase = running ? "detail" : "child";
      return press(key);
    }
    if (!footer || !text) return;
    const queued = Number(/(\d+) queued/.exec(footer)?.[1] ?? 0);
    if (phase === "child") {
      if (!empty) return;
      queue = queued;
      phase = "draft";
      return { type: "paste", text, bracketed: true };
    }
    if (phase === "draft") {
      if (input !== `❯ ${flat(text)}`) return;
      phase = "receipt";
      return press("enter");
    }
    if (phase === "receipt" && empty && lines.includes(`❯ ${flat(text)}`)) {
      if (queued > queue) return { type: "done", value: { state: "queued" } };
      if (!running && lines.some((l) => /esc to stop/i.test(l))) return { type: "done", value: { state: "delivered" } };
    }
    return;
  });
}
