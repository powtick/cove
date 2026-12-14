// Who did something: written by the gateway into `ext._cove` (api.md §1.5) and kept in the audit log.
import * as z from "zod";

import { Id } from "./common.js";

export const CoveActorSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("device"), device: Id, client: Id.optional() }).describe("A person: an app on a device, or the command line in a terminal outside Cove."),
    z.object({ kind: z.literal("agent"), session: Id }).describe("An agent in another session (M3)."),
    z.object({ kind: z.literal("task"), task: Id, run: Id }).describe("A scheduled task."),
    z.object({ kind: z.literal("extension"), extension: Id }).describe("An extension (not in the MVP; the type stays)."),
    z.object({ kind: z.literal("system") }).describe("The hub itself (for example the resume after a service switch)."),
  ])
  .describe("Who did it (`Actor` in the docs).");
export type CoveActor = z.infer<typeof CoveActorSchema>;
