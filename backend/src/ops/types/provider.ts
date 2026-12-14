import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";
import { Id, Version } from "./common.js";

export const ProviderSchema = z.object({
  id: Id,
  name: z.string(),
  agent: z.string(),
  config_text: z.string().describe("Normalized native configuration with all credentials removed."),
  key_last4: z.string().optional(),
  created_at: TimestampSchema,
  version: Version,
});
export type Provider = z.infer<typeof ProviderSchema>;

// Keep the brackets outside the character class for both JavaScript and Swift regexes.
export const ModelName = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9._/:@-]|\[|\])*$/);
export const ModelFields = z.object({
  name: ModelName,
  context_window: z.int().positive(),
  efforts: z.array(z.string().regex(/^[a-z0-9_-]+$/)),
  default_effort: z.string().nullable(),
  image_input: z.boolean(),
  other: z.string().optional().describe("Additional native model settings."),
});
export const ProviderModelSchema = ModelFields.extend({ id: Id, provider: Id, version: Version });
export type ProviderModel = z.infer<typeof ProviderModelSchema>;

export { type MenuModel, MenuModelSchema } from "../../shared/schemas/model.js";
