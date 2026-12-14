import type { FirstInput } from "@agent-bridge/protocol";
import type { CoveActor } from "../../ops/index.js";
import { letterParts } from "../../ops/letter.js";
import type { SqlRunner } from "../../platform/db.js";
import { sessionLocation } from "../db/repos/session-location.js";
import { stampExt } from "../stamp.js";

export async function authoredInput(db: SqlRunner, actor: CoveActor, input: FirstInput): Promise<FirstInput> {
  const parts = actor.kind === "agent" ? letterParts(input.parts, actor.session, (await sessionLocation(db, actor.session))?.name) : input.parts;
  return { ...input, parts, ext: stampExt(input.ext, ["from"], { from: actor }) };
}
