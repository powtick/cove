import { knownEvent } from "@agent-bridge/protocol";
import type { InputStrategy, Step } from "./input.js";
import { flat, menuCommand, menuKey, refuse, screenSteps, strategy, toPresses } from "./steps.js";

export interface TaskMenu {
  key: string;
  /** Set to false when the id snapshot comes from a separate index, outside background.tasks. */
  tracksBackground?: boolean;
  blocked(lines: string[]): boolean;
  commandReady(lines: string[], draft: string): boolean;
  /** Row text detects a changing view. Only the native id order selects a target. */
  view(lines: string[]): { rows: { selected: boolean; running: boolean; text: string }[]; actionable: boolean } | undefined;
}

/** Navigate a complete native picker, counting only running rows. The id snapshot guards against changes during navigation. */
export function stopInTaskMenu(ids: readonly string[], position: number, menu: TaskMenu): InputStrategy {
  if (position < 0 || position >= ids.length || new Set(ids).size !== ids.length) return refuse("invalid_target");
  let phase: "start" | "command" | "picker" | "submitted" | "closed" = "start";
  let initialPrompt: string;
  let promptVisibleAtStop = false;
  let previous: number | undefined;
  let list: string | undefined;
  let changed = false;
  let remaining: string[] = [];
  const wrong = { type: "abort" as const, abort: { reason: "invalid_target", message: "task list changed or is incomplete" } };
  const press = (key: string) => ({ type: "keys" as const, keys: toPresses([key]) });
  const input = screenSteps((lines, obs) => {
    const box = obs.screen_state?.input;
    if (phase === "start") {
      if (menu.view(lines) || menu.blocked(lines) || changed) return wrong;
      const step = menuCommand(obs, "/tasks");
      if (step.type !== "abort") {
        initialPrompt = lines.join("\n");
        phase = "command";
      }
      return step;
    }
    if (phase === "command") {
      if (!menu.commandReady(lines, box?.text ?? "")) return;
      if (changed) return wrong;
      phase = "picker";
      return press("enter");
    }
    const view = menu.view(lines);
    if (!view) {
      // A single-task detail can close itself on stop. A prompt visible throughout a picker
      // is no evidence of that transition unless the original screen has returned.
      if (phase === "submitted" && box?.ready && box.empty && (!promptVisibleAtStop || lines.join("\n") === initialPrompt)) {
        phase = "closed";
        return { type: "done" };
      }
      return;
    }
    const rows = view.rows;
    const running = rows.filter((row) => row.running);
    if (phase === "submitted") {
      if (running.length === remaining.length && running.every((row, i) => row.text === remaining[i])) return { type: "done" };
      return;
    }
    const shape = rows.map((row) => `${row.running} ${row.text}`).join("\n");
    if (changed || !view.actionable || running.length !== ids.length || (list !== undefined && list !== shape)) return wrong;
    list = shape;
    const key = menuKey(
      rows.map((row) => ({ selected: row.selected, target: row === running[position] })),
      menu.key,
    );
    if (!key) return wrong;
    const selected = rows.findIndex((row) => row.selected);
    if (previous === selected) return;
    previous = selected;
    if (key === menu.key) {
      remaining = running.filter((_, i) => i !== position).map((row) => row.text);
      promptVisibleAtStop = box?.ready === true;
      phase = "submitted";
    }
    return press(key);
  });

  // Escape can interrupt foreground work. Only dismiss a menu we opened, and
  // wait for the empty prompt before returning either success or the error.
  let closing: InputStrategy | undefined;
  return strategy((obs) => {
    if (closing) return closing.step(obs);
    if (menu.tracksBackground !== false) {
      for (const event of obs.events ?? []) {
        const update = knownEvent(event);
        if (update?.type !== "session_updated" || !update.patch.state) continue;
        const { background } = update.patch.state;
        const active = background?.tasks;
        const unsafe = ids.length > 1 && (background?.unordered || background?.incomplete);
        if (unsafe || active?.length !== ids.length || active.some((t, i) => ids[i] !== t.id)) changed = true;
      }
    }
    const step = input.step(obs);
    if (step.type !== "abort" && step.type !== "done") return step;
    const result: Step = phase !== "submitted" && step.type === "abort" && (step.abort.reason === "timed_out" || step.abort.reason === "unexpected") ? wrong : step;
    if (phase === "start" || phase === "closed" || obs.cancelled || obs.local_active || obs.screen_state?.dialog || obs.screen_state?.blocker) return result;
    const box = obs.screen_state?.input;
    const before = obs.screen?.lines.map(flat).join("\n");
    if (phase === "command") {
      const draft = box?.text;
      if (!draft || draft.length <= 1 || !"/tasks".startsWith(draft)) return result;
    } else if (box?.ready && box.empty && before === initialPrompt) return result;
    // After Enter we own the menu, even if its hints changed beyond recognition.
    const key = phase === "command" ? "ctrl+u" : "escape";
    closing = screenSteps((lines, next) => {
      const box = next.screen_state?.input;
      // The transcript and task count can change while the menu is open.
      if (box?.ready && box.empty && lines.join("\n") !== before) return result;
      return;
    });
    return { type: "do", actions: [press(key)] };
  });
}
