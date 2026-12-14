/**
 * Capability suites: the behavior of every card (9.2) as checks that run
 * on a {@link World} with an agent's {@link AgentScript}. A case runs when
 * the agent declares its card and the script has what the case needs;
 * otherwise it is skipped with the reason.
 *
 * ```ts
 * for (const c of capabilityCases(echoScript)) test(`${c.card}: ${c.title}`, c.run, { skip: c.skip });
 * ```
 */

import { parseAgentVersion, versionInRange } from "@agent-bridge/adapter";

import { World, type WorldStores } from "../world.js";
import { backgroundCases } from "./background.js";
import type { CapabilityCase } from "./case.js";
import { inputCases } from "./input.js";
import { interactionCases } from "./interaction.js";
import { lifecycleCases } from "./lifecycle.js";
import { raceCases } from "./races.js";
import { restartCases } from "./restart.js";
import type { AgentScript } from "./script.js";
import { syncCases } from "./sync.js";
import { terminalCases } from "./terminal.js";

export { type AgentScriptEntry, type AgentScriptSource, agentScripts, type CaseExpectations, caseKey } from "./agent-scripts.js";
export * from "./case.js";
export { echoScript, lastTyped } from "./echo-script.js";
export { type PlayerOptions, type PlayerState, type ScenarioPlayer, type ScriptKit, scriptKit } from "./fixture-script.js";
export { BatchStore, type HostedCase, type HostedCaseOptions, hostedCases, hostedStoreCases } from "./hosted.js";
export { type HubCase, type HubCaseOptions, type HubEnv, hostsCases, hubCases } from "./hosts.js";
export type { AgentScript, StartOptions } from "./script.js";

/** Every case, in card order. */
export const CAPABILITY_CASES: readonly CapabilityCase[] = [...syncCases, ...inputCases, ...backgroundCases, ...interactionCases, ...terminalCases, ...lifecycleCases, ...restartCases, ...raceCases];

/** A case ready to run for one agent. */
export interface RunnableCase {
  readonly card: string;
  readonly title: string;
  /** Why it is skipped, if it is. */
  readonly skip?: string;
  /** The case restarts the product (see {@link CapabilityCase.reopens}). */
  readonly reopens?: true;
  run(): Promise<void>;
}

/** Options of {@link capabilityCases}. */
export interface CapabilityCaseOptions {
  /** Where the cases' worlds keep their sessions (default in memory): run the suite on a product's store. */
  readonly stores?: WorldStores;
}

/** The cases for one agent, each with a fresh world. */
export function capabilityCases(script: AgentScript, options: CapabilityCaseOptions = {}): RunnableCase[] {
  const version = script.version ?? "1.0.0";
  const parsedVersion = parseAgentVersion(version);
  return CAPABILITY_CASES.map((c) => {
    const declaration = script.agent.capabilities?.[c.card];
    const missing = c.needs.filter((n) => script[n] === undefined);
    const skip =
      c.card !== "protocol" && !c.card.startsWith("bridge.") && !declaration
        ? `${script.agent.id} does not declare ${c.card}`
        : declaration?.versions && !(parsedVersion && versionInRange(declaration.versions, parsedVersion))
          ? `${script.agent.id} does not offer ${c.card} on ${version}`
          : missing.length > 0
            ? `the ${script.agent.id} script has no ${missing.join(", ")}`
            : c.applies?.(script);
    return {
      card: c.card,
      title: c.title,
      ...(c.reopens ? { reopens: true as const } : {}),
      ...(skip === undefined ? {} : { skip }),
      run: async () => {
        const world = new World({
          adapters: [script.agent],
          ...(options.stores ? { stores: options.stores } : {}),
          config: { lifecycle: { agents: [{ id: script.agent.id, version }] }, import: { agents: [script.agent.id] } },
        });
        await c.run({ world, script });
      },
    };
  });
}
