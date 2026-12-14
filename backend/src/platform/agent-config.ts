// Reads a small local agent settings or model catalog file, without exposing it to logs.
import { open } from "node:fs/promises";

const MAX_CONFIG_BYTES = 4 * 1024 * 1024;

export async function readAgentConfig(path: string, format: "toml" | "json"): Promise<unknown> {
  try {
    const file = await open(path, "r");
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size > MAX_CONFIG_BYTES) return undefined;
      const text = await file.readFile({ encoding: "utf8" });
      return format === "toml" ? parseToml(text) : JSON.parse(text);
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/** Parsing errors can contain the complete input, including credentials. */
export function parseToml(text: string): unknown {
  try {
    return Bun.TOML.parse(text);
  } catch {
    return undefined;
  }
}
