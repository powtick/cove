import { type Capabilities, CapabilitiesSchema, type JsonObject, SESSION_CAPABILITIES, WithheldCapabilitySchema } from "@agent-bridge/protocol";
import * as z from "zod";

import {
  type AgentDefinition,
  type FactCondition,
  type FormName,
  type InputKind,
  manifestOf,
  parseRequirement,
  type Requirement,
  type ResolveHints,
  requirementGroups,
  type StructuredFacet,
  type TerminalFacet,
} from "./define.js";
import { type Diagnostic, DiagnosticSchema } from "./diagnostics.js";
import { manifestStatus, parseAgentVersion, type SupportStatus, SupportStatusSchema, versionInRange } from "./manifest.js";

/** What the product found out about the agent: version and facts from its own IO (paths, settings, branch). Business data goes into `ext`. */
export interface Env {
  readonly agent_version?: string;
  readonly facts?: Readonly<Record<string, string>>;
}

/** What one session has. The bridge keeps it current as sources appear. */
export interface SessionFacts extends Env {
  readonly form: FormName;
  /** A terminal plane. */
  readonly terminal_readable?: boolean;
  /** A terminal the bridge may type into. */
  readonly terminal_writable?: boolean;
  /** The product feeds screen snapshots. */
  readonly screen?: boolean;
  /** An OSC 7501 report was seen. */
  readonly osc?: boolean;
  /** A session record file is being read. */
  readonly transcript?: boolean;
  /** A structured connection is open. */
  readonly agent_link?: boolean;
  /** Hook events installed for this agent. */
  readonly installed_hooks?: readonly string[];
  /** The bridge may hold hooks for remote answers (`permission_hold`). */
  readonly hold_hooks?: boolean;
  /** Started outside the product: written to by someone else. */
  readonly external?: boolean;
}

export const WithheldSchema = WithheldCapabilitySchema.extend({
  missing: z.array(z.string()).optional().describe("Unmet requirements of the closest requirement group."),
});
export type Withheld = z.infer<typeof WithheldSchema>;

export const ProfileSchema = z
  .object({
    status: SupportStatusSchema,
    agent_version: z.string().optional().describe("Version the profile was resolved for."),
    capabilities: CapabilitiesSchema.describe("Session capabilities offered."),
    withheld: z.array(WithheldSchema).describe("Session capabilities not offered, and why (undeclared ones as `not_supported_by_agent`)."),
    notes: z.array(z.string()).describe("Notes from the adapter."),
    diagnostics: z.array(DiagnosticSchema).describe("Why the version policy or requirements narrowed capabilities."),
  })
  .describe("An agent definition resolved for one session.");
export type Profile = z.infer<typeof ProfileSchema>;

const FIXED_REASONS: Readonly<Record<string, string>> = {
  "terminal.read": "no_terminal",
  "terminal.write": "read_only_terminal",
  screen: "no_screen",
  osc: "no_osc",
  transcript: "no_transcript",
  "agent.link": "no_agent_link",
};

/** Reason names for unmet requirements. */
function reasonOf(requirement: Requirement, facts: SessionFacts, facet: TerminalFacet | StructuredFacet): string {
  const { kind, name } = parseRequirement(requirement);
  const fixed = FIXED_REASONS[kind];
  if (fixed !== undefined) return fixed;
  if (kind === "hook_hold") return (facts.installed_hooks ?? []).includes(name!) ? "hold_disabled" : "hook_missing";
  if (kind === "hook") return "hook_missing";
  if (kind === "input") return typeof facet.input[name as InputKind] === "function" ? "read_only_terminal" : "not_supported_by_agent";
  return "condition_failed";
}

function canInput(facts: SessionFacts): boolean {
  return facts.form === "terminal" ? facts.terminal_writable === true : facts.agent_link === true;
}

function satisfied(requirement: Requirement, facet: TerminalFacet | StructuredFacet, facts: SessionFacts): boolean {
  const terminal = facts.form === "terminal" ? (facet as TerminalFacet) : undefined;
  switch (requirement) {
    case "terminal.read":
      return terminal !== undefined && facts.terminal_readable === true;
    case "terminal.write":
      return terminal !== undefined && facts.terminal_writable === true;
    case "screen":
      return terminal?.sources.screen !== undefined && facts.screen === true;
    case "osc":
      return terminal !== undefined && facts.osc === true;
    case "transcript":
      return terminal?.sources.transcript !== undefined && facts.transcript === true;
    case "agent.link":
      return terminal === undefined && facts.agent_link === true;
    case "agent.launch":
      // The product launches the new process; the version policy and external sessions withhold it (it acts on the agent).
      return true;
  }
  const { kind, name } = parseRequirement(requirement);
  if (kind === "hook_hold") {
    const hooks = terminal?.sources.hooks;
    return hooks !== undefined && hooks.holdBudgetMs !== undefined && facts.hold_hooks === true && hooks.required.some((h) => h.event === name) && (facts.installed_hooks ?? []).includes(name!);
  }
  if (kind === "hook") {
    return (terminal?.sources.hooks?.required.some((h) => h.event === name) ?? false) && (facts.installed_hooks ?? []).includes(name!);
  }
  if (kind === "input") return canInput(facts) && typeof facet.input[name as InputKind] === "function";
  return false;
}

/**
 * Whether a requirement means acting on the agent: writing to it, or
 * starting it again (`agent.launch`). An untested version or a session
 * started elsewhere does not get such capabilities, so it is read-only.
 */
function actsOnAgent(requirement: Requirement): boolean {
  const { kind } = parseRequirement(requirement);
  return kind === "terminal.write" || kind === "agent.link" || kind === "input" || kind === "agent.launch";
}

function conditionHolds(condition: FactCondition, facts: SessionFacts): boolean {
  const value = facts.facts?.[condition.fact];
  if (value === undefined) return (condition.unknown ?? "fail") === "pass";
  if (condition.in && !condition.in.includes(value)) return false;
  if (condition.not_in?.includes(value)) return false;
  return true;
}

/**
 * Resolves an agent definition for one session, with the version policy:
 *
 * - a tested version gets what it declares and the session meets;
 * - an untested or unknown version inside the supported range, and a
 *   version outside it, are bridged with every capability that writes to
 *   or starts the agent withheld (`untested_version` / `unsupported_version`);
 *   the read-only ones stay;
 * - a declaration's `versions` and `when` conditions, the facet's vetoes and
 *   unmet requirements withhold it too (the closest `any` group explains why);
 * - session capabilities the agent does not declare are listed as
 *   `not_supported_by_agent`.
 *
 * `strict_tested_only` (refusing untested versions outright) is the bridge's
 * job: it looks at `status`.
 */
export interface ResolveProfileOptions {
  /** Allow write capabilities for known versions inside `manifest.supported` that are not in `manifest.tested`. Default false. */
  readonly allowUntestedWrites?: boolean;
}

export function resolveProfile(agent: AgentDefinition, facts: SessionFacts, options?: ResolveProfileOptions): Profile {
  const facet = agent.forms[facts.form];
  const versionless = facts.form === "terminal" && (facet as TerminalFacet | undefined)?.version.from === "none";
  const status: SupportStatus = !facet ? "unsupported" : versionless ? "supported" : manifestStatus(manifestOf(agent, facts.form), facts.agent_version);
  const base = { status, ...(facts.agent_version === undefined ? {} : { agent_version: facts.agent_version }) };
  const diagnostics: Diagnostic[] = [];
  if (!facet) {
    return { ...base, capabilities: {}, withheld: [], notes: [`${agent.name} has no ${facts.form} form`], diagnostics };
  }
  const allowWrite = status === "supported" || (status === "untested" && facts.agent_version !== undefined && options?.allowUntestedWrites === true);
  if (status !== "supported") {
    const code = status === "unsupported" ? "unsupported_version" : facts.agent_version === undefined ? "version_unknown" : "untested_version";
    const effect = allowWrite ? "bridged with writes enabled" : "bridged read-only";
    diagnostics.push({
      code,
      severity: "warning",
      message:
        facts.agent_version === undefined
          ? `${agent.name}: version unknown; bridged read-only`
          : `${agent.name} ${facts.agent_version} is ${status === "unsupported" ? "outside the supported versions" : "not a tested version"}; ${effect}`,
      data: { status, ...(facts.agent_version === undefined ? {} : { version: facts.agent_version }) },
    });
  }
  const versionReason = status === "unsupported" ? "unsupported_version" : "untested_version";
  const hints: ResolveHints = facet.resolve?.(facts) ?? {};
  const version = facts.agent_version === undefined ? undefined : parseAgentVersion(facts.agent_version);
  const capabilities: Capabilities = {};
  const withheld: Withheld[] = [];
  const declared = new Set<string>();

  for (const key of Object.keys(agent.capabilities ?? {}).sort()) {
    const declaration = agent.capabilities![key]!;
    const groups = requirementGroups(declaration.requires, facts.form);
    if (groups === undefined) continue;
    declared.add(key);
    // The closest group: the one with the fewest unmet requirements.
    let best: { group: readonly Requirement[]; missing: Requirement[] } | undefined;
    for (const group of groups) {
      const missing = group.filter((r) => !satisfied(r, facet, facts));
      if (!best || missing.length < best.missing.length) best = { group, missing };
    }
    const reasons = new Set<string>();
    const missing: string[] = [...(best?.missing ?? [])];
    for (const r of best?.missing ?? []) reasons.add(reasonOf(r, facts, facet));
    const acts = (best?.group ?? []).some(actsOnAgent);
    if (acts && !allowWrite) {
      reasons.add(versionReason);
      missing.push("tested");
    }
    if (acts && facts.external) {
      reasons.add("external_session");
      missing.push("own_terminal");
    }
    if (declaration.versions && !(version && versionInRange(declaration.versions, version))) {
      reasons.add(versionReason);
      missing.push("version");
    }
    for (const condition of declaration.when ?? []) {
      if (!conditionHolds(condition, facts)) {
        reasons.add("condition_failed");
        missing.push(`fact:${condition.fact}`);
      }
    }
    if (hints.withhold?.includes(key)) {
      reasons.add("not_supported_by_agent");
      missing.push("adapter");
    }
    if (reasons.size === 0) {
      capabilities[key] = declaration.params ?? {};
      continue;
    }
    const sorted = [...reasons].sort();
    withheld.push({ capability: key, reasons: sorted, missing });
    diagnostics.push({
      code: "capability_withheld",
      severity: "info",
      capability: key,
      message: `${key} withheld: ${sorted.join(", ")}`,
      data: { missing } as JsonObject,
    });
  }
  for (const key of SESSION_CAPABILITIES) {
    if (!declared.has(key)) withheld.push({ capability: key, reasons: ["not_supported_by_agent"] });
  }
  withheld.sort((a, b) => (a.capability < b.capability ? -1 : a.capability > b.capability ? 1 : 0));
  return { ...base, capabilities, withheld, notes: [...(hints.notes ?? [])], diagnostics };
}
