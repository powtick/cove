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
import { jsonObject } from "../handlers/context.js";
import { COVE_EXT, requestScopeOf } from "../stamp.js";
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
});

export type CreateStamp = z.infer<typeof CreateStampSchema>;
export type StartDeps = Pick<SessionDeps, "clock" | "newId" | "launches">;

interface Started {
  readonly stamp: CreateStamp;
  readonly device: string;
  readonly refs: readonly string[];
  readonly result: OpResult<"session/create">;
}

export async function recordStarted(tx: SqlRunner, deps: StartDeps, { stamp, device, refs, result }: Started) {
  const now = deps.clock.now();
  const id = result.session.id;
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
    },
    now,
  );
  if (!inserted) return;
  await recordUses(tx, { session: id, refs, newId: deps.newId }, now);
  await settleRequest(tx, requestScopeOf(stamp.created_by), stamp.request_id, { ok: true, result: jsonObject(result) }, now);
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
  return { stamp, device, refs: launch?.refs ?? [], result: { session: SessionSchema.parse(summary) } };
}
