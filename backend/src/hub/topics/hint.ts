// A launch may have a terminal and run hooks before its session row exists.
import type { TopicRepo } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { getDevice } from "../db/repos/devices.js";
import { getTopic } from "../db/repos/topics.js";
import type { InFlightLaunches } from "../sessions/launches.js";
import { topicDirectories } from "./repos.js";

export function describeMain(name: string, device: string, path: string, repos: TopicRepo[], outside: boolean) {
  const entries = repos.map((r) => ({ name: r.name, device: r.device_name, path: r.path, note: r.note, ...(r.removed && { removed: true }) }));
  const lines = [
    `This session is the main conversation of the Cove topic ${JSON.stringify(name)}.`,
    `Its home repository is on ${JSON.stringify(device)} at ${JSON.stringify(path)}.`,
    `Other repositories in the topic: ${JSON.stringify(entries)}.`,
  ];
  if (outside) lines.push("Read AGENTS.md in the topic home first.");
  return lines.join(" ");
}

export async function mainHint(db: SqlRunner, launches: InFlightLaunches, device: string, session: string) {
  const { rows } = await db.query(
    `select t.id,t.name,s.workspace_id,s.subdir from session_topics t
   join sessions s on s.id=t.main_session where t.main_session=$1 and s.node_device_id=$2 and s.archived_at is null`,
    [session, device],
  );
  const row = rows[0];
  if (row) {
    const entry = (await topicDirectories(db, [String(row.id)])).get(String(row.id));
    if (entry?.home.path) return describeMain(String(row.name), entry.home.device_name, entry.home.path, entry.repos, row.workspace_id !== entry.home.workspace || !!row.subdir);
    return undefined;
  }
  const launch = launches.forSession(device, session);
  const intent = launch?.topic;
  if (!intent?.home) return undefined;
  const info = "start" in intent ? intent : await replacementInfo(db, intent.replace, intent.replaces);
  if (!info) return undefined;
  return describeMain(info.name, (await getDevice(db, device))?.name ?? device, intent.home.path, info.repos ?? [], launch?.workspace !== intent.home.workspace || !!launch?.subdir);
}

async function replacementInfo(db: SqlRunner, id: string, session: string) {
  const topic = await getTopic(db, id);
  if (topic?.main_session !== session) return undefined;
  return { name: topic.name, repos: (await topicDirectories(db, [id])).get(id)?.repos };
}
