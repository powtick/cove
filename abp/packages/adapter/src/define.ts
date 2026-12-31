import {
  type AgentAction,
  type Answer,
  type BackgroundTask,
  CAPABILITY_PARAMS,
  type CapabilityParams,
  type ConfigOption,
  type InputPart,
  type Interaction,
  type JsonValue,
  parseCapabilityKey,
  type Result,
  type Session,
  type SessionSource,
  type Turn,
} from "@agent-bridge/protocol";

import type { Decoder, DecoderContext } from "./decoder.js";
import type { HookSource } from "./hooks.js";
import type { InputStrategy } from "./input.js";
import type { Framing, LaunchRequest, LaunchSpec } from "./launch.js";
import type { Manifest, VersionRange, VersionSource } from "./manifest.js";
import type { Env, Profile } from "./resolve.js";
import type { ScreenSource, ScreenState } from "./screen.js";
import type { CommandSource, HistorySource, TrustSource } from "./sources.js";
import type { TerminalQuirks } from "./terminal.js";
import type { TranscriptSource } from "./transcript.js";

/** Access forms an agent can be bridged through. Only `terminal` is specified so far. */
export const FORMS = ["terminal", "sdk", "appServer", "acp"] as const;
export type FormName = (typeof FORMS)[number];

/** The session source of each form. */
export const FORM_SOURCES: Readonly<Record<FormName, SessionSource>> = {
  terminal: "terminal",
  sdk: "sdk",
  appServer: "app-server",
  acp: "acp",
};

/** The form for a session source, if it is one an adapter can provide. */
export function formOfSource(source: SessionSource): FormName | undefined {
  return FORMS.find((f) => FORM_SOURCES[f] === source);
}

/**
 * Input kinds; each is one step machine. `fork` is only for agents that
 * fork inside their own UI; `exit` quits the agent normally (closing, or
 * restarting to apply a setting). Withdrawing queued input is bridge logic.
 */
export const INPUT_KINDS = ["prompt", "steer", "interrupt", "agent_message", "background_stop", "respond", "set_config", "command", "action", "rewind", "fork", "exit"] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

/** What an input factory gets besides the request. */
export interface InputContext {
  /** The product supplies prompt snapshots and enables the startup screen gate. */
  readonly wait_for_prompt?: boolean;
  readonly facts?: Readonly<Record<string, string>>;
  /** The session's resolved profile. */
  readonly profile: Profile;
  /** The session object as the bridge sees it now. */
  readonly session: Session;
  /** Interactions that still wait for an answer. */
  readonly interactions: readonly Interaction[];
  /** The latest parsed screen. */
  readonly screen_state?: ScreenState;
}

/** How an input's file references and staged attachments are written into its text (6.1). */
export interface ReferenceStyle {
  /** A workspace file reference (`input.mentions@1`), by its path relative to the workspace. Default `@<path>`. */
  readonly file?: (path: string) => string;
  /** An inline staged attachment (`input.attachments@1`), by its local path. Default `@<path>`. */
  readonly attachment?: (path: string, part: Extract<InputPart, { readonly type: "image" | "attachment" }>) => string;
  /** When present, ordinary files go on separate lines after the input instead of inline. */
  readonly attachmentLine?: (path: string) => string;
}

/**
 * A turn a rewind removes, as the bridge hands it to the adapter: the turn,
 * and the text of the first user message it recorded in it (absent when
 * none was seen, or for a turn the agent started itself).
 */
export type RewindTurn = Turn & { readonly prompt?: string };

/** A request to type text: a prompt or steering. */
export interface TextInputRequest {
  readonly queue?: boolean;
  readonly input_id: string;
  readonly parts: readonly InputPart[];
  /** The text parts joined, with file references and staged attachments written the adapter's way by the bridge's helper. */
  readonly text: string;
  /** Paths of staged attachments, by `ref`. */
  readonly attachments?: Readonly<Record<string, string>>;
}

/**
 * One step machine per input kind. A kind left out is not supported: every
 * capability that requires `input:<kind>` is withheld automatically.
 */
export interface InputFactories {
  /** Native edit or promotion. A return uses the draft restored by interrupt. */
  readonly editQueue?: (ctx: InputContext, request: { action: "cancel" | "promote" | "return"; texts: string[]; images?: number; plain?: string[] }) => InputStrategy;
  readonly prompt?: (ctx: InputContext, request: TextInputRequest) => InputStrategy;
  readonly steer?: (ctx: InputContext, request: TextInputRequest & { readonly turn?: string }) => InputStrategy;
  readonly interrupt?: (ctx: InputContext, request: { readonly turn?: string }) => InputStrategy;
  /** Confirm the sub-agent's identity and return the delivery state in the final step's value. */
  readonly agent_message?: (ctx: InputContext, request: { readonly agent: string; readonly text: string }) => InputStrategy;
  /** Only an explicit bulk request may stop more than one task. */
  readonly background_stop?: (ctx: InputContext, request: { readonly task: BackgroundTask } | { readonly all: true }) => InputStrategy;
  readonly respond?: (
    ctx: InputContext,
    request: {
      /** The current occurrence, with its options, questions and any held hook. */
      readonly interaction: Interaction;
      readonly option?: string;
      readonly answers?: readonly Answer[];
      readonly reason?: string;
      readonly values?: Readonly<Record<string, JsonValue>>;
      /** For forms: accept (with `values`), decline or cancel. Default `accept`. */
      readonly action?: "accept" | "decline" | "cancel";
      readonly allow_persist?: boolean;
      /** For `interaction/approve_edited`. */
      readonly edited_input?: JsonValue;
    },
  ) => InputStrategy;
  /** Settings that apply `now`. */
  readonly set_config?: (ctx: InputContext, request: { readonly id: string; readonly value: string }) => InputStrategy;
  readonly command?: (ctx: InputContext, request: { readonly input_id: string; readonly name: string; readonly args?: string }) => InputStrategy;
  readonly action?: (ctx: InputContext, request: { readonly action: AgentAction; readonly params?: Readonly<Record<string, string>>; readonly input_id?: string }) => InputStrategy;
  readonly rewind?: (
    ctx: InputContext,
    request: {
      readonly to: string;
      readonly files: "restore" | "keep";
      readonly resend?: TextInputRequest;
      /**
       * The turns that go, oldest first (`to` is the first), with their
       * prompts: what an agent's rewind picker shows. For a fork from an
       * earlier turn they are the original session's turns after the fork
       * point, and the session where it runs has not decoded them yet.
       */
      readonly removed: readonly RewindTurn[];
    },
  ) => InputStrategy;
  readonly fork?: (ctx: InputContext) => InputStrategy;
  readonly exit?: (ctx: InputContext) => InputStrategy;
}

/** Notes and vetoes a facet adds for one environment. */
export interface ResolveHints {
  /** Human-readable notes (known issues, why something is withheld). */
  readonly notes?: readonly string[];
  /** Declared capabilities to withhold in this environment. */
  readonly withhold?: readonly string[];
}

/** OSC 7501 as a raw source. Reports are always recorded; this only says whether the bridge answers the support probe. */
export interface OscSource {
  readonly answerProbe: boolean;
}

/** What a rewind would do, worked out by the adapter from the turns it removes. */
export interface RewindPlan {
  /** What the agent can do with files: put them back, or leave them; empty when it does not handle files. */
  readonly files: readonly ("restore" | "keep")[];
  /** The withdrawn user input, to put back into a client's input box. */
  readonly returns_text?: string;
}

/** The terminal access form: an agent running in a terminal the product owns. */
export interface TerminalFacet {
  /** Overrides the top-level manifest. */
  readonly manifest?: Manifest;
  /** Where the agent version comes from. */
  readonly version: VersionSource;
  /** Version-specific notes and vetoes. */
  readonly resolve?: (env: Env) => ResolveHints;
  /** Where the agent's native data comes from. */
  readonly sources: {
    readonly hooks?: HookSource;
    readonly transcript?: TranscriptSource;
    readonly osc?: OscSource;
    readonly screen?: ScreenSource;
  };
  /** Raw records → events. */
  readonly decoder: (ctx: DecoderContext) => Decoder;
  /** Step machines that type into the terminal. */
  readonly input: InputFactories;
  /** How the product's terminal emulator treats the agent's queries. */
  readonly terminal?: TerminalQuirks;
  /** The command line for a terminal the product starts. */
  readonly launch?: (request: LaunchRequest) => Result<LaunchSpec, string>;
  /**
   * Launch settings the agent does not distinguish in its own raw sources (for
   * example, a launch flag that looks like another mode on screen). When this
   * returns a non-empty record, the bridge appends a `launch_config` input raw
   * record so the decoder can tell them apart and replay deterministically.
   */
  readonly recordLaunchConfig?: (config: Readonly<Record<string, string>>, previous?: readonly ConfigOption[]) => Record<string, string> | undefined;
  /** How file references and staged attachments are written into an input. Default `@<path>` for both. */
  readonly references?: ReferenceStyle;
  /** The agent's own history on this machine (`bridge.import@1`). */
  readonly history?: HistorySource;
  /** Slash commands (`session.commands@1`). */
  readonly commands?: CommandSource;
  /** Folder trust written ahead of time. */
  readonly trust?: TrustSource;
  /** What a rewind to `to` would do, from the turns it removes, oldest first, with their prompts (`session.rewind@1`). */
  readonly rewindPlan?: (removed: readonly RewindTurn[]) => RewindPlan;
}

/** A structured access form (the agent's SDK, its own server, ACP). Specified in a later phase; kept so adapters can sketch it. */
export interface StructuredFacet {
  readonly manifest?: Manifest;
  readonly resolve?: (env: Env) => ResolveHints;
  readonly launch: (request: LaunchRequest) => Result<LaunchSpec, string>;
  readonly framing: Framing;
  /** The opening exchange, run as soon as the connection is open. */
  readonly handshake?: (ctx: { readonly profile: Profile }) => InputStrategy;
  readonly decoder: (ctx: DecoderContext) => Decoder;
  readonly input: InputFactories;
  /** How file references and staged attachments are written into an input. Default `@<path>` for both. */
  readonly references?: ReferenceStyle;
}

/** One facet per access form the adapter supports. */
export interface Forms {
  readonly terminal?: TerminalFacet;
  readonly sdk?: StructuredFacet;
  readonly appServer?: StructuredFacet;
  readonly acp?: StructuredFacet;
}

/**
 * What a session must have for a capability:
 *
 * - `terminal.read`: a terminal plane;
 * - `terminal.write`: a terminal the bridge may type into;
 * - `screen`: a screen parser, and the product feeds screen snapshots;
 * - `osc`: an OSC 7501 report was seen;
 * - `transcript`: a session record file is being read;
 * - `agent.link`: an open structured connection;
 * - `hook:<event>`: that hook is installed;
 * - `hook_hold:<event>`: installed, and the bridge may hold it for a remote answer
 *   (`permission_hold` on and the adapter gives a hold budget);
 * - `input:<kind>`: the step machine exists and the session can take input;
 * - `agent.launch`: the capability starts the agent again, in a new process the
 *   product launches (`bridge.lifecycle@1`). Nothing of the session is needed,
 *   so it always holds; it marks the capability as acting on the agent.
 */
export type Requirement = "terminal.read" | "terminal.write" | "screen" | "osc" | "transcript" | "agent.link" | "agent.launch" | `hook:${string}` | `hook_hold:${string}` | `input:${InputKind}`;

/** A requirement split into its kind and argument: `hook:Stop` → `{ kind: "hook", name: "Stop" }`. */
export function parseRequirement(requirement: string): { kind: string; name?: string } {
  const at = requirement.indexOf(":");
  return at < 0 ? { kind: requirement } : { kind: requirement.slice(0, at), name: requirement.slice(at + 1) };
}

/** Every requirement of a list, or every requirement of any one group. */
export type Requires = readonly Requirement[] | { readonly any: readonly (readonly Requirement[])[] };

/** A condition on a fact (from the product's IO, `SessionSpec.facts`, or reported by the decoder). */
export interface FactCondition {
  readonly fact: string;
  /** Holds when the value is one of these. */
  readonly in?: readonly string[];
  /** Holds when the value is none of these. */
  readonly not_in?: readonly string[];
  /** When the fact is unknown. Default `fail`. */
  readonly unknown?: "pass" | "fail";
}

/** How an agent offers one capability. */
export interface CapabilityDeclaration {
  /** What the session must have: for every form, or per form (forms not named do not offer it). */
  readonly requires: Requires | Readonly<Partial<Record<FormName, Requires>>>;
  /** Parameter object. Default `{}`. */
  readonly params?: CapabilityParams;
  /** Only these agent versions. */
  readonly versions?: VersionRange;
  /** Conditions that must all hold. */
  readonly when?: readonly FactCondition[];
}

/** Everything one agent needs to be bridged, declared in one place. */
export interface AgentDefinition {
  /** The product reads these files and supplies only the adapter-selected facts. */
  readonly settings?: { path(home: string): string; facts(contents: string): Record<string, string> };
  /** Lowercase letters, digits and `-` (`claude-code`). Clients only display it. */
  readonly id: string;
  readonly name: string;
  /** Default version claims of every form. */
  readonly manifest: Manifest;
  /** Capabilities keyed `id@major`, each with what it depends on. The bridge resolves them per session. */
  readonly capabilities?: Readonly<Record<string, CapabilityDeclaration>>;
  /** One facet per access form; at least one. */
  readonly forms: Forms;
}

/** Agent ids: lowercase letters, digits and `-` (`claude-code`). */
export const AGENT_ID_RE = /^[a-z][a-z0-9-]*$/;

const BRAND = Symbol.for("agent-bridge.agent-definition");
const REQUIREMENT_RE = new RegExp(`^(terminal\\.read|terminal\\.write|screen|osc|transcript|agent\\.link|agent\\.launch|hook:[^\\s]+|hook_hold:[^\\s]+|input:(${INPUT_KINDS.join("|")}))$`);

/** The requirement groups of a declaration for a form: one group for an all-of list. `undefined` when the form does not offer it. */
export function requirementGroups(requires: CapabilityDeclaration["requires"], form: FormName): (readonly Requirement[])[] | undefined {
  const forForm = (r: Requires): (readonly Requirement[])[] => ("any" in r ? [...r.any] : [r as readonly Requirement[]]);
  if (Array.isArray(requires)) return forForm(requires as readonly Requirement[]);
  if ("any" in requires) return forForm(requires as Requires);
  const perForm = (requires as Partial<Record<FormName, Requires>>)[form];
  return perForm === undefined ? undefined : forForm(perForm);
}

function allGroups(requires: CapabilityDeclaration["requires"]): (readonly Requirement[])[] {
  return FORMS.flatMap((f) => requirementGroups(requires, f) ?? []);
}

/**
 * Declares an agent adapter. Checks the definition and throws a `TypeError`
 * naming the first problem (a broken definition is a programming error): a
 * bad id, no forms, a malformed capability key, an unknown requirement, or
 * a hook requirement the terminal facet does not list.
 */
export function defineAgent<const D extends AgentDefinition>(definition: D): D & AgentDefinition {
  const fail = (message: string): never => {
    throw new TypeError(`defineAgent(${JSON.stringify(definition.id)}): ${message}`);
  };
  if (!AGENT_ID_RE.test(definition.id)) fail("id must be lowercase letters, digits and '-'");
  if (!FORMS.some((f) => definition.forms[f] !== undefined)) fail("declare at least one form");
  const hookEvents = new Set(definition.forms.terminal?.sources.hooks?.required.map((h) => h.event) ?? []);
  for (const [key, declaration] of Object.entries(definition.capabilities ?? {})) {
    if (!parseCapabilityKey(key)) fail(`capability key ${key} is not \`id@major\``);
    if (!Array.isArray(declaration.requires) && !("any" in declaration.requires)) {
      for (const form of Object.keys(declaration.requires)) if (!(FORMS as readonly string[]).includes(form)) fail(`${key}: unknown form ${form}`);
    }
    const groups = allGroups(declaration.requires);
    if ("any" in declaration.requires && (declaration.requires as { any: unknown[] }).any.length === 0) fail(`${key}: \`any\` needs at least one group`);
    for (const requirement of groups.flat()) {
      if (!REQUIREMENT_RE.test(requirement)) fail(`${key}: unknown requirement ${requirement}`);
      const { kind, name } = parseRequirement(requirement);
      const hook = kind === "hook" || kind === "hook_hold" ? name : undefined;
      if (hook !== undefined && !hookEvents.has(hook)) fail(`${key}: requires ${requirement} but the terminal facet does not list that hook`);
    }
    for (const condition of declaration.when ?? []) if (condition.fact === "") fail(`${key}: a condition needs a fact`);
    const params = Object.hasOwn(CAPABILITY_PARAMS, key) ? CAPABILITY_PARAMS[key as keyof typeof CAPABILITY_PARAMS].safeParse(declaration.params ?? {}) : undefined;
    if (params && !params.success) fail(`${key}: params do not fit the card: ${params.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ")}`);
  }
  Object.defineProperty(definition, BRAND, { value: true, enumerable: false });
  return definition;
}

/** Whether `value` was produced by {@link defineAgent}. */
export function isAgentDefinition(value: unknown): value is AgentDefinition {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[BRAND] === true;
}

/** The facet of `form`, if the agent offers it. */
export function facetOf(agent: AgentDefinition, form: FormName): TerminalFacet | StructuredFacet | undefined {
  return agent.forms[form];
}

/** Decoder name for sources: `<agent>/<source>`. */
export function decoderName(agent: AgentDefinition, form: FormName): string {
  return `${agent.id}/${FORM_SOURCES[form]}`;
}

/** The manifest that applies to a form. */
export function manifestOf(agent: AgentDefinition, form: FormName): Manifest {
  return agent.forms[form]?.manifest ?? agent.manifest;
}

/** Which capabilities depend on a hook, for install screens. */
export function capabilitiesUsingHook(agent: AgentDefinition, event: string): string[] {
  return Object.entries(agent.capabilities ?? {})
    .filter(([, d]) =>
      allGroups(d.requires)
        .flat()
        .some((r) => r === `hook:${event}` || r === `hook_hold:${event}`),
    )
    .map(([key]) => key)
    .sort();
}
