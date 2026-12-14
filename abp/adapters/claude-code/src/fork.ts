import type { ForkProjection } from "@agent-bridge/adapter";
import { type Interaction, type Item, interactionOpen, type RawData } from "@agent-bridge/protocol";

/** A native message UUID survives a fork even when Claude gives the copied prompt a different promptId. */
export interface NativeLine {
  readonly turn: string;
  /** A projected line gets its child transcript path when the child opens its first main file. */
  readonly file?: string;
}

function forkItemBody(item: Item, decoded: ReadonlyMap<string, Item>): Item["body"] {
  if (item.body.type === "user_message") {
    const { input_id: _parentInput, ...message } = item.body;
    return message;
  }
  if (item.body.type !== "tool_call") return item.body;
  // The decoder has the full tool content before bridge truncation.
  const body = decoded.get(item.id)?.body ?? item.body;
  return body.type === "tool_call" && (body.status === "running" || body.status === "pending") ? { ...body, status: "unknown" } : body;
}

export function* forkRecords(history: ForkProjection, lines: ReadonlyMap<string, NativeLine>, inherited: ReadonlySet<string>, decoded: ReadonlyMap<string, Item>): Iterable<RawData> {
  const kept = new Set(history.turns.map((t) => t.id));
  const byTurn = new Map<string, string[]>();
  const omitted = new Set(inherited);
  for (const [uuid, line] of lines) {
    if (!kept.has(line.turn)) {
      omitted.add(uuid);
      continue;
    }
    omitted.delete(uuid);
    const ids = byTurn.get(line.turn);
    if (ids) ids.push(uuid);
    else byTurn.set(line.turn, [uuid]);
  }
  // A child can see the entire native prefix before its requested rewind finishes.
  if (omitted.size) yield { text: JSON.stringify({ uuids: [...omitted] }) };
  for (const { input: _parentInput, ...turn } of history.turns) {
    yield { text: JSON.stringify({ turn: turn.status === "running" ? { ...turn, status: "unknown" } : turn, uuids: byTurn.get(turn.id) ?? [] }) };
  }
  for (const item of history.items) {
    yield { text: JSON.stringify({ item: { ...item, final: true, body: forkItemBody(item, decoded) } }) };
  }
  for (const i of history.interactions) {
    // The parent still owns any unanswered card. The child can only display its history.
    const interaction: Interaction = interactionOpen(i.state) ? { ...i, state: "cancelled", answerable: [], resolution: { outcome: "cancelled", by: { route: "agent" }, at: i.created_at } } : i;
    yield { text: JSON.stringify({ interaction }) };
  }
}
