// A plugin's settings by field key. On the wire they are a JSON object (Swift has no type for a value that is one of
// three primitives); the hub parses them with this, and against the manifest's fields.
import * as z from "zod";

export const PluginSettingsSchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string())]));
export type PluginSettings = z.infer<typeof PluginSettingsSchema>;
