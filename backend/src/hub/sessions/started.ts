// A successful create can reach the hub through the reply or the hosted summary. The session insert
// chooses the winner, including when the reply and the store write are in concurrent transactions.
import { SessionSchema, type SessionSummary } from "@agent-bridge/protocol";
import * as z from "zod";
import type { OpResult } from "../../ops/index.js";
import { SessionNameSchema } from "../../ops/session.js";
import { CoveActorSchema } from "../../ops/types/actor.js";
import { CheckoutSchema } from "../../ops/types/checkout.js";
import { Id, RequestId } from "../../ops/types/common.js";
import type { SqlRunner } from "../../platform/db.js";
import { recordUses } from "../db/repos/files.js";
import { dispatchedCreateDevice, settleRequest } from "../db/repos/requests.js";
import { insertSession } from "../db/repos/session-writes.js";
import { errorData } from "../gateway/frames.js";
import { jsonObject } from "../handlers/context.js";
import { ok } from "../outcome.js";
import { COVE_EXT, requestScopeOf } from "../stamp.js";
import { enterTopic, leaveMain, type TopicIntent, TopicIntentSchema, topicOutcome } from "../topics/started.js";
import { DelegationSchema, recordDelegation } from "./delegations.js";
import type { SessionDeps } from "./deps.js";

const CreateStampSchema = z.object({
  launch: Id,
  request_id: RequestId,
  created_by: CoveActorSchema,
  name: SessionNameSchema.optional(),
  checkout: CheckoutSchema,
  worktree: Id.optional(),
  subdir: z.string().optional(),
  service: Id.optional(),
  model: z.string().optional(),
  model_id: Id.optional(),
  effort: z.string().optional(),
  topic: TopicIntentSchema.optional(),
  delegation: DelegationSchema.optional(),
});

export type CreateStamp = z.infer<typeof CreateStampSchema>;
export type StartDeps = Pick<SessionDeps, "clock" | "newId" | "launches"> & {
  readonly wakeJobs?: (() => void) | undefined;
  /** A session opened for a topic was recorded without its reply. */
  readonly topicStarted?: ((intent: TopicIntent) => void) | undefined;
};

interface Started {
  readonly stamp: CreateStamp;
  readonly device: string;
  readonly refs: readonly string[];
  readonly result: OpResult<"session/create">;
}

export function reportField({ delegation, created_by }: CreateStamp) {
  if (delegation) return { report: !!delegation.input && delegation.route.length > 0 };
  return created_by.kind === "device" && !created_by.client ? { report: false } : {};
}

export async function recordStarted(tx: SqlRunner, deps: StartDeps, { stamp, device, refs, result }: Started) {
  const now = deps.clock.now();
  const id = result.session.id;
  const topic = stamp.topic && (await enterTopic(tx, stamp.topic, id, now));
  const inserted = await insertSession(
    tx,
    {
      id,
      device,
      created_by: stamp.created_by,
      name: stamp.name,
      request_id: stamp.request_id,
      workspace_id: stamp.checkout.workspace,
      worktree_id: stamp.worktree,
      subdir: stamp.subdir,
      service: stamp.service,
      model_id: stamp.model_id,
      effort: stamp.effort,
      topic_id: topic,
    },
    now,
  );
  if (!inserted) return;
  if (stamp.delegation) {
    await tx.query("update sessions set report_default=$2 where id=$1", [id, stamp.delegation.route.length > 0]);
    await recordDelegation(tx, deps, id, stamp.delegation);
  }
  if (stamp.topic) await leaveMain(tx, deps, stamp.topic, id, now);
  await recordUses(tx, { session: id, refs, newId: deps.newId }, now);
  const outcome = stamp.topic ? await topicOutcome(tx, stamp.topic, result) : ok(result);
  await settleRequest(
    tx,
    requestScopeOf(stamp.created_by),
    stamp.request_id,
    outcome.ok ? { ok: true, result: jsonObject(outcome.value) } : { ok: false, error: errorData(outcome.error, outcome.data) },
    now,
  );
}

/** A bridge publishes starting before it knows whether the terminal can launch, and exited on failure. */
export async function missingCreate(db: SqlRunner, deps: StartDeps, summary: SessionSummary, host: string | undefined): Promise<Started | undefined> {
  if (summary.state.presence !== "live" || !host || summary.host?.id !== host) return;
  const stamp = CreateStampSchema.safeParse(summary.ext?.[COVE_EXT]).data;
  if (!stamp || stamp.created_by.kind === "extension") return;
  const device = await dispatchedCreateDevice(db, requestScopeOf(stamp.created_by), stamp.request_id, host, summary.id);
  if (!device) return;
  const launch = deps.launches.find(stamp.launch);
  if (launch && (launch.device !== device || (launch.session !== undefined && launch.session !== summary.id))) return;
  return { stamp, device, refs: launch?.refs ?? [], result: { session: SessionSchema.parse(summary), ...reportField(stamp) } };
}
