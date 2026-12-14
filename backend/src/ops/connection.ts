// Methods of the connection itself, not of a resource (docs/architecture/api.md §2, §4.2): `_cove/hello` after ABP
// `initialize`, then `_cove/watch` and `_cove/unwatch`. Any paired client may call them; the gateway answers.
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import type { ErrorName } from "./errors.js";
import { HubModuleSchema } from "./modules.js";
import { ClientKindSchema, Empty, Id, SharedConstantsSchema } from "./types/index.js";
import { UnwatchParamsSchema, WatchParamsSchema, WatchResultSchema } from "./watch.js";

export const HelloParamsSchema = z.object({
  api: z.array(z.int().min(1)).min(1).describe("`_cove` API versions the client speaks."),
  client: z.object({ kind: ClientKindSchema, version: z.string().min(1) }),
});

export const HelloResultSchema = z.object({
  api: z.int().min(1).describe("The version both use."),
  hub: z.object({ id: Id, name: z.string(), version: z.string() }),
  client: z.object({ id: Id, device: Id.describe("This client's device: “this device”.") }),
  modules: z.array(HubModuleSchema),
  server_time: TimestampSchema,
  constants: SharedConstantsSchema,
});

export interface ConnectionMethod {
  readonly description: string;
  readonly params: z.ZodType;
  readonly result: z.ZodType;
  readonly errors: readonly ErrorName[];
}

export const CONNECTION_METHODS = {
  hello: {
    description: "Says which `_cove` API the client speaks and learns who it is. Nothing else may be called before it.",
    params: HelloParamsSchema,
    result: HelloResultSchema,
    errors: ["client_outdated", "unsupported_version"],
  },
  watch: {
    description: "Subscribes to topics, each from a cursor.",
    params: WatchParamsSchema,
    result: WatchResultSchema,
    errors: [],
  },
  unwatch: {
    description: "Ends subscriptions.",
    params: UnwatchParamsSchema,
    result: Empty,
    errors: [],
  },
} as const satisfies Record<string, ConnectionMethod>;
