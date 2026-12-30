// Project snapshots stay useful after a project disappears. Resolve a whole page in two queries.
import { type TopicHome, type TopicRepo, type TopicRepoInput, TopicRepoSchema } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { IDS, idList, json, text, textOrNull } from "../db/repos/row.js";
import { Refused } from "../outcome.js";

const repoKey = (r: TopicRepoInput) => JSON.stringify([r.device, r.workspace]);

async function projects(db: SqlRunner, entries: TopicRepoInput[]) {
  const live = new Map<string, TopicRepo>();
  if (!entries.length) return live;
  const { rows } = await db.query(
    `select w.device_id, w.id, w.path, w.data->>'name' as name, d.name as device_name
    from device_workspaces w join devices d on d.id=w.device_id
    left join topic_homes h on h.device=w.device_id and h.workspace=w.id
    where w.id in ${IDS} and h.topic is null and w.data->>'home_topic' is null`,
    [idList(entries.map((r) => r.workspace))],
  );
  for (const row of rows) {
    const repo = { device: text(row, "device_id"), workspace: text(row, "id"), name: text(row, "name"), device_name: text(row, "device_name"), path: text(row, "path"), removed: false };
    live.set(repoKey(repo), repo);
  }
  return live;
}

export async function resolveRepos(db: SqlRunner, inputs: TopicRepoInput[] = [], saved: TopicRepo[] = []): Promise<TopicRepo[]> {
  const old = new Map(saved.map((r) => [repoKey(r), r]));
  const live = await projects(db, inputs);
  const seen = new Set<string>();
  return inputs.map((input) => {
    const key = repoKey(input);
    if (seen.has(key)) throw new Refused("invalid_params");
    seen.add(key);
    const repo = live.get(key) ?? old.get(key);
    if (!repo) throw new Refused("not_found");
    const { note: _, ...fields } = repo;
    return { ...fields, removed: !live.has(key), ...(input.note && { note: input.note }) };
  });
}

export async function topicDirectories(db: SqlRunner, ids: readonly string[]) {
  const { rows } = await db.query(
    `select t.id, coalesce((select jsonb_agg(case when rd.name is null then entry else entry || jsonb_build_object('device_name',rd.name) end order by n)
    from jsonb_array_elements(t.repos) with ordinality as r(entry,n) left join devices rd on rd.id=entry->>'device'),'[]') as repos, d.id as device, d.name, h.workspace, h.path from session_topics t
    join sessions s on s.id=t.main_session join devices d on d.id=s.node_device_id
    left join topic_homes h on h.topic=t.id and h.active and h.device=d.id where t.id in ${IDS}`,
    [idList(ids)],
  );
  const dirs = new Map<string, { home: TopicHome; repos: TopicRepo[] }>();
  for (const row of rows) {
    const id = text(row, "id"),
      device = text(row, "device"),
      workspace = textOrNull(row, "workspace");
    const home = { device, device_name: text(row, "name"), ready: !!workspace, ...(workspace && { workspace, path: text(row, "path"), files: `topic-home:${id}:${device}` }) };
    dirs.set(id, { home, repos: TopicRepoSchema.array().parse(json(row, "repos")) });
  }
  const live = await projects(
    db,
    [...dirs.values()].flatMap((d) => d.repos),
  );
  for (const dir of dirs.values()) dir.repos = dir.repos.map((r) => ({ ...r, ...(live.get(repoKey(r)) ?? { removed: true }) }));
  return dirs;
}

export async function saveRepos(tx: SqlRunner, topic: string, repos: TopicRepo[], now?: Date) {
  await tx.query(
    `update session_topics set repos=$2::text::jsonb
   ${now ? ", version=version+1, updated_at=$3" : ""} where id=$1`,
    [topic, JSON.stringify(repos), ...(now ? [now.toISOString()] : [])],
  );
}
