// What another version of a plugin asks for or brings that the installed one did not: said before updating.
import type { PluginManifest } from "@cove/backend/ops";

export interface Additions {
  readonly hosts: readonly string[];
  readonly events: readonly string[];
  readonly tools: readonly string[];
  /** Required settings, to fill in before it works again. */
  readonly settings: readonly string[];
}

/** Null when nothing is added. */
export function additions(before: PluginManifest, after: PluginManifest): Additions | null {
  const hosts = new Set(before.hosts);
  const events = new Set(before.events.map((event) => event.type));
  const tools = new Set(before.tools.map((tool) => tool.name));
  const required = new Set(before.config.flatMap((field) => (field.required ? [field.key] : [])));
  const added: Additions = {
    hosts: after.hosts.filter((host) => !hosts.has(host)),
    events: after.events.filter((event) => !events.has(event.type)).map((event) => event.name),
    tools: after.tools.filter((tool) => !tools.has(tool.name)).map((tool) => tool.title),
    settings: after.config.filter((field) => field.required && !required.has(field.key)).map((field) => field.label),
  };
  return Object.values(added).some((list: readonly string[]) => list.length > 0) ? added : null;
}
