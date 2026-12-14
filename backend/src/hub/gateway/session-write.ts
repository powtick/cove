// Cove-specific checks before a permitted ABP session write is forwarded through the gateway.
import { Buffer } from "node:buffer";
import { canonicalJson, type InputPart, METHODS } from "@agent-bridge/protocol";

import { recordUses } from "../db/repos/files.js";
import { attachmentRefs, checkAttachments } from "../files/access.js";
import { commitTx, jsonObject } from "../handlers/context.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import type { SessionCaller } from "../sessions/deps.js";
import { type ForkPlan, prepareFork } from "../sessions/fork.js";
import { stampExt } from "../stamp.js";
import type { Params } from "./frames.js";
import type { OpDeps } from "./ops.js";
import { actorOf, type Principal } from "./policy/index.js";

export interface ConfirmedFork {
  readonly caller: SessionCaller;
  readonly plan: ForkPlan;
}

const sessionWrites = ["session/prompt", "session/steer", "session/command", "session/agent_message", "session/background_stop"] as const;

export function isSessionWrite(method: string): method is (typeof sessionWrites)[number] {
  return sessionWrites.some((write) => write === method);
}

/** Only these methods have extra work after the gateway's normal authorization. */
export async function prepareSessionWrite(deps: OpDeps, principal: Principal, method: string, params: Params | undefined): Promise<Outcome<ConfirmedFork | undefined>> {
  if (method !== "session/fork" && !isSessionWrite(method)) return ok(undefined);
  const caller = { actor: actorOf(principal) };

  if (method === "session/fork") {
    const parsed = METHODS[method].params.safeParse(params);
    if (!parsed.success) return refuse("invalid_params");
    const fork = parsed.data;
    if (fork.preview === true) return ok(undefined);
    // ABP fingerprints the stamped params. An exact retry must carry the same stamp rather than mint a new one.
    const ext = stampExt(fork.ext, [], {});
    const launch = Buffer.from(deps.secretBox.requestFingerprint(method, canonicalJson(jsonObject({ fork: { ...fork, ext }, actor: caller.actor })))).toString("hex");
    const plan = await prepareFork(deps, caller, { parent: fork.session, first_input: fork.first_input, launch });
    if (!plan.ok) return plan;
    return ok(plan.value === undefined ? undefined : { caller, plan: plan.value });
  }

  const parsed = METHODS[method].params.safeParse(params);
  if (!parsed.success) return refuse("invalid_params");
  // ABP slash commands only have string args; prompt and steer carry structured parts.
  const parts: readonly InputPart[] = "parts" in parsed.data ? parsed.data.parts : [];
  if (attachmentRefs(parts).length === 0) return ok(undefined);
  return commitTx(deps)(async (tx) => {
    const now = deps.clock.now();
    const refs = await checkAttachments(tx, { session: parsed.data.session, parts }, now);
    if (!refs.ok) return refs;
    // The node can request the bytes as soon as it receives the input, before the RPC result comes back.
    await recordUses(tx, { session: parsed.data.session, refs: refs.value, newId: deps.newId }, now);
    return ok(undefined);
  });
}
