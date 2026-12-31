// Topics as clients and agents see them (docs/architecture/topics.md): the rows with how many sessions each has, and
// one topic's sessions in the order they were sent out.
import type { SessionSummary } from "@agent-bridge/protocol";

import { type SessionTopic, sessionName, type TopicMember } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { listSessions, type SessionListRow } from "../db/repos/sessions.js";
import { type TopicRow, topicCounts } from "../db/repos/topics.js";

import { topicDirectories } from "./repos.js";

export async function topicViews(db: SqlRunner, rows: readonly TopicRow[]): Promise<SessionTopic[]> {
  if (rows.length === 0) return [];
  const dirs = await topicDirectories(
    db,
    rows.map((row) => row.id),
  );
  const counts = await topicCounts(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({ ...row, ...dirs.get(row.id), ...(counts.get(row.id) ?? { open: 0, waiting: 0, closed: 0 }) }));
}

function statusOf(row: SessionListRow): TopicMember["status"] {
  const { state } = row.summary;
  if (row.archived_at !== null || state.presence === "exited") return "closed";
  if (state.startup_blocked || state.activity === "waiting") return "waiting";
  if (state.error) return "failed";
  return state.activity === "working" ? "working" : "idle";
}

function memberView(row: SessionListRow, main: string, parent: string | undefined): TopicMember {
  const { summary }: { summary: SessionSummary } = row;
  const name = sessionName(summary.ext);
  const repo = summary.workspace?.repo?.name ?? summary.workspace?.name;
  return {
    id: row.id,
    ...(name !== undefined && { name }),
    ...(summary.title !== undefined && { title: summary.title }),
    main: row.id === main,
    ...(parent !== undefined && { parent }),
    status: statusOf(row),
    agent: summary.agent.id,
    device: summary.host?.name ?? row.device,
    ...(repo !== undefined && { repo }),
    ...(summary.workspace?.branch !== undefined && { branch: summary.workspace.branch }),
  };
}

/** Everything under one session, each followed by what it sent out itself. */
function inOrder(main: string, rows: readonly SessionListRow[]): TopicMember[] {
  const known = new Set(rows.map((row) => row.id));
  const parentOf = ({ id, created_by: by }: SessionListRow) => (id !== main && by.kind === "agent" && by.session !== id && known.has(by.session) ? by.session : undefined);
  const under = new Map<string | undefined, SessionListRow[]>();
  for (const row of rows) under.set(parentOf(row), [...(under.get(parentOf(row)) ?? []), row]);
  const out: TopicMember[] = [];
  const add = (parent: string | undefined, siblings: readonly SessionListRow[]) => {
    for (const row of siblings) {
      out.push(memberView(row, main, parent));
      add(row.id, under.get(row.id) ?? []);
    }
  };
  const outermost = under.get(undefined) ?? [];
  add(undefined, [...outermost.filter((row) => row.id === main), ...outermost.filter((row) => row.id !== main)]);
  return out;
}

export async function topicMembers(db: SqlRunner, topic: TopicRow): Promise<TopicMember[]> {
  const rows = await listSessions(db, { archived: false, includeArchived: true, topic: topic.id });
  return inOrder(topic.main_session, rows);
}
