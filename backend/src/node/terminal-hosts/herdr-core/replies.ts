// What herdr-core's replies and events say, in the node's own terms.
import { programBaseName } from "../../../platform/process.js";
import type { TerminalRecord } from "../host.js";
import type { HcJson } from "./connection.js";
import { HcEndDataSchema, type HcEventData, HcEventParamsSchema, type HcTerminal, HcTerminalListSchema, HcTerminalSchema } from "./schema.js";

export function readTerminal(value: unknown, platform: NodeJS.Platform): TerminalRecord | undefined {
  const parsed = HcTerminalSchema.safeParse(value);
  return parsed.success ? terminalRecord(parsed.data, platform) : undefined;
}

function terminalRecord(terminal: HcTerminal, platform: NodeJS.Platform): TerminalRecord {
  return {
    terminal: terminal.address,
    state: terminal.state,
    labels: terminal.labels ?? {},
    cols: terminal.cols,
    rows: terminal.rows,
    ...(terminal.pid == null ? {} : { pid: terminal.pid }),
    ...(terminal.foreground && {
      foreground: {
        pid: terminal.foreground.pid,
        program: programBaseName(terminal.foreground.argv?.[0] || terminal.foreground.name || "", platform),
        cwd: terminal.foreground.cwd ?? "",
      },
    }),
    ...(terminal.keep === undefined ? {} : { keep: terminal.keep }),
    ...readEnd(terminal),
  };
}

export function readTerminals(value: unknown, platform: NodeJS.Platform): TerminalRecord[] {
  const parsed = HcTerminalListSchema.safeParse(value);
  // A malformed reply proves nothing about which programs survived the restart.
  if (!parsed.success) throw new Error("herdr-core terminal.list returned an unexpected result");
  return parsed.data.terminals.map((terminal) => terminalRecord(terminal, platform));
}

export function readEvent(message: HcJson): { readonly type: string; readonly terminal: string; readonly data: HcEventData } | undefined {
  if (message.method !== "event") return undefined;
  const parsed = HcEventParamsSchema.safeParse(message.params);
  if (!parsed.success || parsed.data.terminal === undefined) return undefined;
  return { type: parsed.data.type, terminal: parsed.data.terminal, data: parsed.data.data ?? {} };
}

export function readEnd(value: unknown): { readonly exitCode?: number; readonly signal?: number | string; readonly reason?: string } {
  const parsed = HcEndDataSchema.safeParse(value);
  if (!parsed.success) return {};
  return {
    ...(parsed.data.exit_code == null ? {} : { exitCode: parsed.data.exit_code }),
    ...(parsed.data.signal == null ? {} : { signal: parsed.data.signal }),
    ...(parsed.data.reason == null ? {} : { reason: parsed.data.reason }),
  };
}
