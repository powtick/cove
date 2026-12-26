// The arguments of a tool, read from its JSON Schema, for trying it by hand.
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";

export interface Argument {
  readonly name: string;
  readonly text: string;
}

/** What a tool takes: each argument and what the plugin says about it. */
export function argumentsOf(schema: JsonObject): readonly Argument[] {
  const properties = isJsonObject(schema.properties) ? schema.properties : {};
  return Object.entries(properties).map(([name, property]) => ({ name, text: isJsonObject(property) && typeof property.description === "string" ? property.description : "" }));
}

/** Arguments to start from: every required one, empty. */
export function blankArguments(schema: JsonObject): string {
  const required = Array.isArray(schema.required) ? schema.required.filter((name) => typeof name === "string") : [];
  return JSON.stringify(Object.fromEntries(required.map((name) => [name, ""])), null, 2);
}

/** What was typed, when it is one JSON object. */
export function parsedArguments(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
