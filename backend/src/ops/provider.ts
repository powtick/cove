import * as z from "zod";
import { defineOp } from "./define.js";
import { Empty, Id, MenuModelSchema, ModelFields, ProviderModelSchema, ProviderSchema, page, pageParams, RequestId, Version, watchedPage } from "./types/index.js";

const read = { callers: ["client", "cli", "task"], milestone: "M6", audit: false, paged: true } as const;
const write = { callers: ["client", "cli"], human_only: true, milestone: "M6", audit: true } as const;
const provider = z.object({ provider: ProviderSchema });
const model = z.object({ model: ProviderModelSchema });
const providerFields = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .refine((name) => !name.includes("\0")),
  config_text: z.string(),
  api_key: z.string().optional(),
});

export const PROVIDER_OPS = {
  "provider/list": defineOp({
    description: "Lists public provider configurations, optionally for one agent.",
    params: z.object({ ...pageParams, agent: Id.optional() }),
    result: watchedPage(ProviderSchema),
    topic: "services",
    ...read,
  }),
  "provider/create": defineOp({
    description: "Registers a named provider. Paste Claude environment assignments or a Codex model_providers table. Credential values are sealed.",
    params: providerFields.extend({ request_id: RequestId, agent: Id }),
    result: provider,
    errors: ["name_taken", "invalid_secret"],
    ...write,
  }),
  "provider/update": defineOp({
    description: "Edits provider configuration. Omitted credentials are retained.",
    params: providerFields.partial().extend({ provider: Id, version: Version }),
    result: provider,
    errors: ["name_taken", "invalid_secret"],
    ...write,
  }),
  "provider/remove": defineOp({
    description: "Removes the provider and its models from selection and erases its credentials.",
    params: z.strictObject({ provider: Id }),
    result: Empty,
    ...write,
  }),
  "model/list": defineOp({
    description: "Lists registered models, optionally under one provider.",
    params: z.object({ ...pageParams, provider: Id.optional() }),
    result: page(ProviderModelSchema),
    ...read,
  }),
  "model/create": defineOp({
    description: "Registers a model by its native ID under a provider.",
    params: ModelFields.extend({ request_id: RequestId, provider: Id }),
    result: model,
    errors: ["name_taken", "service_removed"],
    ...write,
  }),
  "model/update": defineOp({
    description: "Edits a registered model and its capabilities.",
    params: ModelFields.partial().extend({ model: Id, version: Version }),
    result: model,
    errors: ["name_taken", "service_removed"],
    ...write,
  }),
  "model/remove": defineOp({ description: "Removes a registered model from future launches.", params: z.object({ model: Id }), result: Empty, ...write }),
  "model/menu": defineOp({
    description: "Returns one model menu group. Omit provider for this device's subscription.",
    params: z.object({ device: Id, agent: Id, provider: Id.optional(), ...pageParams }),
    result: page(MenuModelSchema).extend({ provider: Id.nullable(), name: z.string().nullable() }),
    errors: ["service_not_for_agent", "service_removed"],
    ...read,
  }),
} as const;
