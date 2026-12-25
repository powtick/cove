// What the node knows about each terminal it started (`~/.cove/node/terminals.json`, format 1, mode 0600).
// The host holds the terminal and the `cove.session` label finds it again; this file remembers the launch
// facts only the node knows — agent, run, directory, native id, and whether it is an install/login terminal.
import { type TerminalDisplay, TerminalDisplaySchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { DEFAULT_TERMINAL_DISPLAY, NODE_LOCAL_FORMAT_VERSION } from "../../shared/constants.js";
import { readJsonFile, writeJsonAtomic } from "../../shared/json-file.js";
import { AgentSetupParamsSchema } from "../../shared/schemas/node.js";

/** The part of an `agent/setup` request a terminal record keeps: which setup it is and for which agent. */
export const TerminalSetupMetaSchema = AgentSetupParamsSchema.pick({ kind: true, agent: true });
export type TerminalSetupMeta = z.infer<typeof TerminalSetupMetaSchema>;

export const TerminalSessionRecordSchema = z.object({
  session: z.string().min(1),
  terminal: z.string().min(1),
  pid: z.int().positive().optional(),
  foreground_pid: z.int().positive().optional().describe("The external agent in this terminal; the root process may be its shell."),
  shell_session: z.string().min(1).optional().describe("The running shell session that owns this foreground agent's terminal."),
  agent: z.string().min(1).optional(),
  run: z.string().min(1).optional(),
  workspace_id: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  subdir: z.string().optional(),
  native_id: z.string().min(1).optional(),
  setup: TerminalSetupMetaSchema.optional(),
  command: z.literal(true).optional().describe("Runs one command and ends with it."),
  display: TerminalDisplaySchema.optional(),
});
export type TerminalSessionRecord = z.infer<typeof TerminalSessionRecordSchema>;

const TerminalRecordsFileSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  terminals: z.array(TerminalSessionRecordSchema),
  last_display: TerminalDisplaySchema.optional(),
});

/** The node's records of the terminals it owns, saved atomically after every change. */
export class TerminalRecords {
  readonly #path: string;
  readonly #records = new Map<string, TerminalSessionRecord>();
  #lastDisplay: TerminalDisplay | undefined;
  #pending: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<TerminalSessionRecord[]> {
    this.#records.clear();
    this.#lastDisplay = undefined;
    const res = await readJsonFile(this.#path, TerminalRecordsFileSchema);
    if (!res.ok) {
      if (res.kind === "missing") return [];
      throw new Error(res.message);
    }
    this.#lastDisplay = res.value.last_display;
    for (const record of res.value.terminals) this.#records.set(record.session, record);
    return this.list();
  }

  list(): TerminalSessionRecord[] {
    return [...this.#records.values()];
  }

  get lastDisplay(): TerminalDisplay {
    return this.#lastDisplay ?? DEFAULT_TERMINAL_DISPLAY;
  }

  /** Record the node fallback and the reporting terminal in the same atomic write. */
  rememberDisplay(record: TerminalSessionRecord & { display: TerminalDisplay }): Promise<void> {
    this.#lastDisplay = record.display;
    return this.upsert(record);
  }

  async upsert(record: TerminalSessionRecord): Promise<void> {
    this.#records.set(record.session, record);
    await this.#enqueue(() => this.#persist());
  }

  async remove(session: string): Promise<boolean> {
    if (!this.#records.delete(session)) return false;
    await this.#enqueue(() => this.#persist());
    return true;
  }

  /** Resolves once every write queued so far is on disk. */
  idle(): Promise<void> {
    return this.#pending;
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const next = this.#pending.then(task, task);
    this.#pending = next.catch(() => undefined);
    return next;
  }

  #persist(): Promise<void> {
    return writeJsonAtomic(this.#path, { format: NODE_LOCAL_FORMAT_VERSION, terminals: [...this.#records.values()], last_display: this.#lastDisplay });
  }
}
