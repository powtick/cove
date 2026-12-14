// What became of a request with a `request_id` (docs/architecture/api.md §1.4), for `result_unknown`.
import { JsonValueSchema, openEnum } from "@agent-bridge/protocol";
import * as z from "zod";

import { defineOp } from "./define.js";
import { CoveErrorDataSchema } from "./errors.js";

export const RequestStateSchema = openEnum(
  ["pending", "dispatched", "done", "failed", "unknown"],
  "Where a request is: not yet sent to the node, sent, finished, failed, or sent and its result lost (not replayed by itself).",
);

export const REQUEST_OPS = {
  "request/get": defineOp({
    description: "The state of one of the caller's own requests. After the node reconnects the hub settles `unknown` ones it can.",
    params: z.object({ request_id: z.string().min(1) }),
    result: z.object({
      state: RequestStateSchema,
      op: z.string().describe("`_cove/…` or an ABP method."),
      code_used: z.boolean().optional().describe("For a pairing or node join code before expiry, whether redemption committed. The issuing request itself remains done."),
      result: JsonValueSchema.optional(),
      error: CoveErrorDataSchema.optional(),
    }),
    callers: ["client", "cli"],
    milestone: "M1",
    audit: false,
  }),
} as const;
