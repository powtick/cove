// The agents the recorder can record: every adapter directory with a
// `test/record.ts` (see profile.ts), built with the recorder's kit.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { background } from "./background.js";
import type { LineTransform } from "./files.js";
import { copySecret, omitLong, put, realHome } from "./lab.js";
import type { RecordFactory, RecordKit, RecordProfile } from "./profile.js";
import type { Run } from "./run.js";

const ADAPTERS = join(import.meta.dir, "..", "..", "..", "..", "adapters");

/** The number of the first numbered dialog option (`1. Yes`, `❯ 2. No`) whose label matches. */
export function option(screen: string, label: RegExp): string | undefined {
  for (const line of screen.split("\n")) {
    const m = /^\s*[❯›>]?\s*(\d+)\.\s+(.*)$/.exec(line);
    if (m && label.test(m[2]!)) return m[1];
  }
  return undefined;
}

/** Ctrl-C, then again once the agent asks (a second press while it shuts down would be taken as a first one). */
async function quitWithCtrlC(r: Run, session: string, again: RegExp): Promise<void> {
  r.keysTo(session, "ctrl+c");
  await r.waitScreen(again, 5_000, session).catch(() => undefined);
  if (r.p(session).alive) r.keysTo(session, "ctrl+c");
}

function jsonLines(fn: (record: Record<string, unknown>) => Record<string, unknown> | undefined): LineTransform {
  return (line) => {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return line;
    }
    if (record === null || typeof record !== "object" || Array.isArray(record)) return line;
    const out = fn(record as Record<string, unknown>);
    return out === undefined ? line : JSON.stringify(out);
  };
}

export const KIT: RecordKit = {
  background,
  realHome,
  put,
  copySecret,
  omitLong,
  jsonLines,
  option,
  quitWithCtrlC,
  mcpFormServer: join(import.meta.dir, "mcp-form-server.ts"),
};

/** Every agent with a profile, by adapter directory. */
export async function recordProfiles(): Promise<RecordProfile[]> {
  const out: RecordProfile[] = [];
  for (const dir of readdirSync(ADAPTERS).sort()) {
    const path = join(ADAPTERS, dir, "test", "record.ts");
    if (dir.startsWith("_") || !existsSync(path)) continue;
    const factory = ((await import(path)) as { default: RecordFactory }).default;
    out.push(factory(KIT));
  }
  return out;
}

/** The profile for a name on the command line: its short name or its adapter id. */
export function findProfile(profiles: readonly RecordProfile[], name: string): RecordProfile | undefined {
  return profiles.find((p) => p.short === name || p.adapter.id === name);
}
