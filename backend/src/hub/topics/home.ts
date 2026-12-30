// Prepare the directory before launching. Only the launch transaction changes the active copy.
import type * as z from "zod";
import { Empty, type SessionTopic, topicHomeReason } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import { HomeChunk, HomeReply, type HomeRequest } from "../../shared/topic-home.js";
import { lockTopic } from "../db/repos/topics.js";
import { jsonObject } from "../handlers/context.js";
import { Refused } from "../outcome.js";
import type { SessionDeps } from "../sessions/deps.js";
import { sessionSummary } from "../sessions/model.js";

export interface HomeLocation {
  device: string;
  workspace: string;
  path: string;
}

export async function recordHome(tx: SqlRunner, topic: string, home: HomeLocation) {
  await tx.query("update topic_homes set active=false where topic=$1 and active and device<>$2", [topic, home.device]);
  await tx.query(
    `insert into topic_homes(topic,device,workspace,path,name,active) select id,$2,$3,$4,name,true from session_topics where id=$1
   on conflict(topic,device) do update set active=true,name=excluded.name,workspace=excluded.workspace,path=excluded.path`,
    [topic, home.device, home.workspace, home.path],
  );
}

function control(deps: SessionDeps, topic: string) {
  const transfer = deps.newId();
  return async <T>(device: string, step: HomeRequest["step"], schema: z.ZodType<T>) => {
    const support = deps.nodes.homes?.(device);
    if (!support) throw new Refused(support === false ? "capability_missing" : "host_unreachable", { device });
    const answer = await deps.nodes.call(device, "topic/home", jsonObject({ topic, transfer, step }));
    if (answer.kind === "lost" || answer.kind === "unreachable") throw new Refused("host_unreachable", { device });
    if (answer.kind === "error") throw new Refused("topic_home_failed", { device, reason: topicHomeReason(answer.data.reason) });
    const result = schema.safeParse(answer.result);
    if (!result.success) throw new Refused("topic_home_failed", { device, reason: "invalid_reply" });
    return result.data;
  };
}

export async function ensureHome(deps: SessionDeps, topic: string, name: string, device: string, policy: "create" | "backfill" | "require") {
  const reply = await control(deps, topic)(device, { action: "ensure", name, existing: policy !== "create", ...(policy === "require" && { required: true }) }, HomeReply);
  return { location: { device, path: reply.path, workspace: reply.workspace }, fingerprint: reply.fingerprint };
}

export async function discardHome(deps: SessionDeps, topic: string, location: HomeLocation, fingerprint: string) {
  const { device, workspace } = location;
  await deps.nodes.call(device, "topic/home", { topic, transfer: deps.newId(), step: { action: "discard", workspace, fingerprint } });
}

const transfers = new WeakMap<SessionDeps["db"], Set<string>>();
export function activeTransfers(deps: SessionDeps) {
  const active = transfers.get(deps.db) ?? new Set<string>();
  transfers.set(deps.db, active);
  return active;
}

async function sourceOf(deps: SessionDeps, topic: string) {
  const row = (await deps.db.query("select device from topic_homes where topic=$1 and active", [topic])).rows[0];
  return row ? String(row.device) : undefined;
}

export async function backfillHomes(deps: SessionDeps, device: string, only?: string) {
  const { rows } = await deps.db.query(
    `select t.id from session_topics t join sessions s on s.id=t.main_session
 left join topic_homes h on h.topic=t.id and h.active
 where (s.node_device_id=$1 or h.device=$1) and h.device is distinct from s.node_device_id and ($2::text is null or t.id=$2)`,
    [device, only ?? null],
  );
  const ready: string[] = [];
  const active = activeTransfers(deps);
  for (const row of rows) {
    const id = String(row.id);
    if (active.has(id)) continue;
    active.add(id);
    try {
      if (await fillOne(deps, id)) ready.push(id);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
    } finally {
      active.delete(id);
    }
  }
  return ready;
}

async function fillOne(deps: SessionDeps, id: string) {
  const row = (await deps.db.query(`select t.name,t.main_session,s.node_device_id from session_topics t join sessions s on s.id=t.main_session where t.id=$1`, [id])).rows[0];
  if (!row) return false;
  const target = String(row.node_device_id);
  const source = await sourceOf(deps, id);
  if (source === target || !deps.nodes.homes?.(target) || (source && !deps.nodes.homes?.(source))) return false;
  const location = source ? await copyHome(deps, id, source, target) : (await ensureHome(deps, id, String(row.name), target, "backfill")).location;
  return deps.db.transaction(async (tx) => {
    const current = await lockTopic(tx, id);
    if (current?.main_session !== row.main_session) return false;
    await recordHome(tx, id, location);
    return true;
  });
}

type Summary = Awaited<ReturnType<typeof sessionSummary>>;
function stopped(summary: Summary) {
  return summary && !summary.pending_inputs && (summary.state.presence === "exited" || (summary.state.activity === "idle" && !summary.pending_interactions && summary.last_turn?.status !== "running"));
}

async function snapshot(deps: SessionDeps, session: string, device: string) {
  const summary = await sessionSummary(deps.db, session);
  if (!stopped(summary)) throw new Refused("topic_home_failed", { device, reason: "source_changed" });
  const { rows } = await deps.db.query("select epoch,id,pos from abp_turns where session=$1 order by epoch desc,pos desc,seq_id desc limit 1", [session]);
  return JSON.stringify([summary?.last_turn, rows[0]]);
}

async function stopTurn(deps: SessionDeps, session: string, device: string) {
  const summary = await sessionSummary(deps.db, session);
  if (!summary || summary.pending_inputs) throw new Refused("topic_home_failed", { device, reason: summary ? "source_changed" : "missing_summary" });
  if (stopped(summary)) return snapshot(deps, session, device);
  const interrupted = await deps.abp.call("session/interrupt", { session, idempotency_key: deps.newId() });
  if (interrupted.kind !== "ok") throw new Refused("topic_home_failed", { device, reason: "interrupt_failed" });
  for (let i = 0; i < 100; i++) {
    if (stopped(await sessionSummary(deps.db, session))) return snapshot(deps, session, device);
    if (!deps.pause) break;
    await deps.pause(100);
  }
  throw new Refused("topic_home_failed", { device, reason: "still_running" });
}

function checkSupport(deps: SessionDeps, device: string) {
  const capable = deps.nodes.homes?.(device);
  if (!capable) throw new Refused(capable === false ? "capability_missing" : "host_unreachable", { device });
}

export async function replacementHome(deps: SessionDeps, current: SessionTopic, device: string, request: string, explicit: boolean) {
  const source = await sourceOf(deps, current.id);
  if (explicit) {
    if (!deps.nodes.homes?.(device) || (source && source !== device)) return;
    return (await optionalHome(deps, current.id, current.name, device, source ? "require" : "backfill"))?.location;
  }
  checkSupport(deps, device);
  if (source && source !== device) {
    checkSupport(deps, source);
    return copyHome(deps, current.id, source, device, { session: current.main_session, request });
  }
  if (!source && current.home && current.home.device !== device) checkSupport(deps, current.home.device);
  return (await ensureHome(deps, current.id, current.name, device, source ? "require" : "backfill")).location;
}

export async function optionalHome(deps: SessionDeps, id: string, name: string, device: string, policy: "create" | "require" | "backfill") {
  if (!deps.nodes.homes?.(device)) return;
  try {
    return await ensureHome(deps, id, name, device, policy);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
  }
}

async function copyHome(deps: SessionDeps, topic: string, source: string, device: string, move?: { session: string; request: string }): Promise<HomeLocation> {
  const call = control(deps, topic);
  let totalBytes: number | undefined;
  const progress = (bytes: number) => move && deps.launchProgress?.({ request_id: move.request, stage: "creating_session", copy: { bytes, total_bytes: totalBytes } });
  const before = move ? await stopTurn(deps, move.session, source) : undefined;
  try {
    let bytes = 0;
    for (;;) {
      const chunk = await call(source, { action: "send" }, HomeChunk);
      if (chunk.total_bytes !== undefined) {
        totalBytes = chunk.total_bytes;
        progress(0);
      }
      if ("digest" in chunk) {
        const result = await call(device, { action: "install", digest: chunk.digest }, HomeReply);
        await call(source, { action: "verify", digest: chunk.digest }, Empty);
        if (move && (await snapshot(deps, move.session, source)) !== before) throw new Refused("topic_home_failed", { device: source, reason: "source_changed" });
        return { device, workspace: result.workspace, path: result.path };
      }
      await call(device, { action: "receive", part: chunk.part }, Empty);
      if (chunk.part.kind === "file") {
        bytes += Buffer.byteLength(chunk.part.bytes, "base64");
        progress(bytes);
      }
    }
  } catch (error) {
    await Promise.allSettled([source, device].map((d) => call(d, { action: "abort" }, Empty)));
    throw error;
  }
}
