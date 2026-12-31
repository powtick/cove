import { type FirstInput, inputText } from "@agent-bridge/protocol";
import type { CoveActor } from "../../ops/index.js";
import { letterParts } from "../../ops/letter.js";
import type { SqlRunner } from "../../platform/db.js";
import { eventStamp } from "../db/repos/plugin-deliveries.js";
import { sessionLocation } from "../db/repos/session-location.js";
import { requestScopeOf, stampExt } from "../stamp.js";

export async function authoredInput(db: SqlRunner, actor: CoveActor, input: FirstInput): Promise<FirstInput> {
  const parts = actor.kind === "agent" ? letterParts(input.parts, actor.session, (await sessionLocation(db, actor.session))?.name) : input.parts;
  const delivery =
    (actor.kind === "device" && actor.client && input.input_id.startsWith("event/")) || (actor.kind === "task" && actor.run === input.input_id)
      ? await eventStamp(db, input.input_id, requestScopeOf(actor), inputText(parts))
      : undefined;
  return { ...input, parts, ext: stampExt(input.ext, ["from"], { from: actor, delivery }) };
}
