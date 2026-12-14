import type { KeyPress } from "@agent-bridge/term";
import * as z from "zod";

/** Terminal queries a program may send. OSC 7501 probes are not here: only the bridge answers them. */
export const TERMINAL_QUERIES = ["da1", "da2", "dsr_cursor", "xtversion", "decrqm", "osc_color", "kitty_keyboard"] as const;
export type TerminalQuery = (typeof TERMINAL_QUERIES)[number];

export const TerminalQuirksSchema = z
  .object({
    answer: z
      .record(z.string(), z.enum(["standard", "never"]))
      .describe("Per query kind: the product's terminal emulator answers as standard, or never (an answer would be typed into the input box)."),
  })
  .describe("How the product's terminal emulator should treat an agent's terminal queries. Remote clients never answer queries.");

/** What an adapter says about its agent's terminal behaviour. */
export interface TerminalQuirks {
  /** Per query kind: answer as standard, or never. Kinds not listed are answered as standard. */
  readonly answer: Partial<Record<TerminalQuery, "standard" | "never">>;
  /** Key sequences with side effects in some states (documentation; step machines avoid them). */
  readonly avoid_keys?: readonly (readonly KeyPress[])[];
}
