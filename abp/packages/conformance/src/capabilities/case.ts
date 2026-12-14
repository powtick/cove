import { defineAgent } from "@agent-bridge/adapter";
import type { SessionSnapshot } from "@agent-bridge/protocol";

import { canonical } from "../compare.js";
import type { World } from "../world.js";
import type { AgentScript } from "./script.js";

/** One prompt and answer typed at the terminal: `question n`, then `answer n`. */
export async function turn(world: World, script: AgentScript, session: string, n: number): Promise<void> {
  await script.deliver!(world, session, `question ${n}`);
  await script.reply!(world, session, `answer ${n}`);
  await script.endTurn!(world, session);
}

/** What a client shows of a session: the cursor, its turns and items, inputs, interactions and state. */
export const shown = (s: SessionSnapshot) => [
  s.cursor,
  s.turns.map((t) => [t.id, t.status]),
  s.items.map((i) => [i.id, i.rev, i.body]),
  s.inputs.map((i) => [i.id, i.state]),
  s.interactions.map((i) => [i.id, i.occurrence, i.state]),
  s.session.state,
];

/** What a case gets. */
export interface CaseContext {
  readonly world: World;
  readonly script: AgentScript;
}

/** One behavior of a capability card, as a check that runs on a {@link World}. */
export interface CapabilityCase {
  /** The card (`session.prompt@1`), or `protocol` for core behavior. */
  readonly card: string;
  readonly title: string;
  /** Script methods the case needs; without them it is skipped. */
  readonly needs: readonly (keyof AgentScript)[];
  /** Why the case does not apply to this agent (a behavior its adapter does not have), if it does not; it is skipped then. */
  readonly applies?: (script: AgentScript) => string | undefined;
  /** The case restarts the product, so a store that opens the data again (`WorldStores.reopen`) is exercised. */
  readonly reopens?: true;
  run(ctx: CaseContext): Promise<void>;
}

/** A failed check. */
export class CheckFailed extends Error {}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CheckFailed(message);
}

export function equal(actual: unknown, expected: unknown, what: string): void {
  const a = canonical(actual);
  const e = canonical(expected);
  if (a !== e) throw new CheckFailed(`${what}: expected ${e}, got ${a}`);
}

/** What a case is made of; without `needs` it needs no script method. */
export interface CaseOptions extends Omit<CapabilityCase, "needs" | "run"> {
  readonly needs?: CapabilityCase["needs"];
  readonly run: CapabilityCase["run"];
}

export const define = ({ needs = [], ...options }: CaseOptions): CapabilityCase => ({ ...options, needs });

/** Input parts that are just text. */
export const text = (t: string) => [{ type: "text" as const, text: t }];

/** The script's agent without some of its cards. */
export function without(agent: AgentScript["agent"], cards: readonly string[]): AgentScript["agent"] {
  const capabilities = Object.fromEntries(Object.entries(agent.capabilities ?? {}).filter(([card]) => !cards.includes(card)));
  return defineAgent({ ...agent, capabilities });
}

/** The user messages of a snapshot, in order. */
export const userTexts = (s: SessionSnapshot): string[] => s.items.flatMap((i) => (i.body.type === "user_message" ? [(i.body as { text: string }).text] : []));
