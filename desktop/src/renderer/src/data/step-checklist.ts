// Projects the single latest active step checklist docked above the composer.
// Reads `session.todos` (available outside pagination) with fallback to the latest completed `todo` tool call
// in an active turn. Works identically for AGY `update_steps`, Codex `update_plan`, and Claude Code todo/task tools.

import { type Turn as AbpTurn, knownItemBody, type SessionSnapshot, type TodoEntry } from "@agent-bridge/protocol";
import type { StepChecklist, TodoItem } from "../conversation";
import { contentOf } from "./steps";

function normalizeTodoStatus(status: string): "pending" | "in_progress" | "completed" | "failed" | "skipped" | "cancelled" {
  switch (status) {
    case "in_progress":
    case "completed":
    case "failed":
    case "skipped":
    case "cancelled":
      return status;
    default:
      return "pending";
  }
}

function isActiveStatus(status: string): boolean {
  const normalized = normalizeTodoStatus(status);
  return normalized === "pending" || normalized === "in_progress";
}

function isTerminalTurn(turn: AbpTurn, openTurns: ReadonlySet<string>): boolean {
  if (openTurns.has(turn.id)) return false;
  if (turn.status === "completed" || turn.status === "interrupted" || turn.status === "failed") return true;
  return turn.status === "unknown" && turn.ended_at !== undefined;
}

function buildChecklist(entries: readonly TodoEntry[], itemId: string, turnId: string | undefined): StepChecklist | undefined {
  if (entries.length === 0) return undefined;
  const mapped: TodoItem[] = entries.map((e) => ({
    ...(e.id ? { id: e.id } : {}),
    text: e.text,
    status: normalizeTodoStatus(e.status),
    ...(e.active_text ? { activeText: e.active_text } : {}),
  }));
  const inProgress = mapped.findIndex((e) => e.status === "in_progress");
  const currentIndex = inProgress >= 0 ? inProgress : mapped.findIndex((e) => e.status === "pending");
  if (currentIndex < 0) return undefined;
  const completed = mapped.filter((e) => e.status === "completed").length;
  const current = mapped[currentIndex];
  return {
    itemId,
    ...(turnId ? { turnId } : {}),
    entries: mapped,
    completed,
    total: mapped.length,
    currentIndex,
    currentTitle: current?.text ?? "",
  };
}

function isOwnerTurnEnded(snapshot: SessionSnapshot, ownerTurnId: string | undefined, abpTurns: ReadonlyMap<string, AbpTurn>, openTurns: ReadonlySet<string>): boolean {
  const { session, turns } = snapshot;
  if (session.archived_at !== undefined || session.state.presence === "exited") return true;
  if (ownerTurnId) {
    const owned = abpTurns.get(ownerTurnId);
    if (owned) return isTerminalTurn(owned, openTurns);
    if (session.state.turn === ownerTurnId) return false;
    return turns.length > 0;
  }
  return turns.length > 0 && turns.every((t) => isTerminalTurn(t, openTurns));
}

function fallbackFromItems(snapshot: SessionSnapshot, openTurns: ReadonlySet<string>): StepChecklist | undefined {
  const lastTurn = snapshot.turns.at(-1);
  if (!lastTurn || isTerminalTurn(lastTurn, openTurns)) return undefined;
  const items = snapshot.items.filter((i) => !i.hidden && !i.parent && i.actor.kind !== "subagent" && i.turn === lastTurn.id).sort((a, b) => a.pos - b.pos);
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item) continue;
    const body = knownItemBody(item.body);
    if (body?.type !== "tool_call" || body.status !== "completed") continue;
    const block = contentOf(body.content, "todo");
    if (!block) continue;
    if (block.entries.length === 0) return undefined;
    const checklist = buildChecklist(block.entries, item.id, lastTurn.id);
    if (checklist) return checklist;
    return undefined;
  }
  return undefined;
}

/**
 * Latest active step checklist for the session dock, or `undefined` when cleared, finished, or the owning turn ended.
 */
export function stepChecklistOf(snapshot: SessionSnapshot, abpTurns: ReadonlyMap<string, AbpTurn>, openTurns: ReadonlySet<string>): StepChecklist | undefined {
  const todos = snapshot.session.todos;
  if (todos) {
    if (todos.entries.length === 0) return undefined;
    const ownerTurnId = todos.turn ?? snapshot.items.find((i) => i.id === todos.item)?.turn;
    if (isOwnerTurnEnded(snapshot, ownerTurnId, abpTurns, openTurns)) return undefined;
    if (!todos.entries.some((e) => isActiveStatus(e.status))) return undefined;
    return buildChecklist(todos.entries, todos.item, ownerTurnId);
  }
  return fallbackFromItems(snapshot, openTurns);
}
