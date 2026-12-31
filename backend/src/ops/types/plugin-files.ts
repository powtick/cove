// A tool accepts local files only in explicitly declared, top-level properties.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

function file(value: JsonValue | undefined) {
  return isJsonObject(value) && value.type === "string" && value.format === "file";
}

export function pluginFileFields(schema: JsonObject) {
  const fields = new Map<string, boolean>();
  if (isJsonObject(schema.properties))
    for (const [key, value] of Object.entries(schema.properties)) {
      if (file(value)) fields.set(key, false);
      else if (isJsonObject(value) && value.type === "array" && file(value.items)) fields.set(key, true);
    }
  return fields;
}

/** Both ends walk in key order. JSON object order can change between the manifest, storage and the wire. */
export function mapPluginFiles(schema: JsonObject, args: JsonObject, convert: (value: string, index: number) => JsonValue) {
  const result = { ...args };
  let index = 0;
  for (const [key, many] of [...pluginFileFields(schema)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!Object.hasOwn(args, key)) continue;
    const value = args[key];
    const one = (path: JsonValue | undefined) => {
      if (typeof path !== "string" || !path.trim() || path.includes("\0")) throw new Error("Give a file path for " + key + ".");
      return convert(path, index++);
    };
    if (many) {
      if (!Array.isArray(value)) throw new Error("Give an array of file paths for " + key + ".");
      result[key] = value.map(one);
    } else result[key] = one(value);
  }
  return result;
}
