// A plugin's settings by field key. On the wire they are a JSON object (Swift has no type for a value that is one of
// three primitives); the hub parses them with this, and against the manifest's fields.
import * as z from "zod";
import type { PluginManifest } from "./plugin-manifest.js";

export const PluginSettingsSchema = z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string())]));
export type PluginSettings = z.infer<typeof PluginSettingsSchema>;

/** The first field whose value does not fit it, or that the plugin does not have. */
export function badSetting(manifest: PluginManifest, settings: PluginSettings): string | undefined {
  return Object.entries(settings).find(([key, value]) => {
    const field = manifest.config.find((one) => one.key === key);
    if (field === undefined) return true;
    if (field.type === "switch") return typeof value !== "boolean";
    if (field.type === "list") return !Array.isArray(value);
    if (typeof value !== "string") return true;
    return field.type === "select" && value !== "" && field.options !== undefined && !field.options.some((option) => option.value === value);
  })?.[0];
}
