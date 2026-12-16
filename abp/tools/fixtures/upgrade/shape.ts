// Normalized shapes for the upgrade comparison: what a recording says that a
// new agent version could legitimately change. Ids, times, durations, token
// counts, free text and paths are left out; kinds, names, statuses, structure
// and the keys written to the agent stay.
import { type AgentDefinition, type Diagnostic, decoderName, formOfSource, resolveProfile, runDecoder, type ScreenState } from "@agent-bridge/adapter";
import type { BridgeOutput } from "@agent-bridge/bridge";
import type { Fixture } from "@agent-bridge/conformance";
import type { Item, SessionSnapshot } from "@agent-bridge/protocol";

import { latin1 } from "../../dev/src/record/scrub.js";

/** A normalized value and where it sits (`items[3].name`). */
export interface JsonDiff {
  readonly path: string;
  readonly baseline: unknown;
  readonly recorded: unknown;
}

/** The first 40 differences between two normalized values (an array whose lengths differ counts as one). */
export function diffJson(baseline: unknown, recorded: unknown): JsonDiff[] {
  const out: JsonDiff[] = [];
  const walk = (a: unknown, b: unknown, at: string): void => {
    if (out.length >= 40) return;
    if (Object.is(a, b)) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) {
        out.push({ path: at === "" ? "[]" : at, baseline: `length ${a.length}`, recorded: `length ${b.length}` });
        return;
      }
      a.forEach((value, i) => {
        walk(value, b[i], `${at}[${i}]`);
      });
      return;
    }
    if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
      for (const key of keys) walk((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], at === "" ? key : `${at}.${key}`);
      return;
    }
    out.push({ path: at === "" ? "value" : at, baseline: a, recorded: b });
  };
  walk(baseline, recorded, "");
  return out;
}

/** A short form of a value for a report. */
export function show(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/** Every field path in a value (`turns[].status`, `session.capabilities.x@1`), values left out. */
export function fieldPaths(value: unknown): string[] {
  return walkFields(value, "");
}

function walkFields(value: unknown, prefix: string): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => walkFields(v, `${prefix}[]`));
  if (value === null || typeof value !== "object") return prefix === "" ? [] : [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, v]) => {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    return v === null || typeof v !== "object" ? [path] : walkFields(v, path);
  });
}

/** One item as shape: its kind, a tool's native name and status, the kinds of its content. */
function itemShape(item: Item, turnIndex: Map<string, number>, interactions: Map<string, string>): Record<string, unknown> {
  const body = item.body as unknown as Record<string, unknown>;
  const common = { turn: turnIndex.get(item.turn) ?? -1, type: body.type };
  switch (body.type) {
    case "tool_call": {
      const content = Array.isArray(body.content) ? (body.content as { type?: string }[]).map((c) => c.type ?? "?") : [];
      return { ...common, name: body.name, kind: body.kind, status: body.status, content };
    }
    case "user_message":
      return { ...common, delivery: body.delivery, origin: body.origin };
    case "agent_message":
      return { ...common, phase: body.phase };
    case "interaction":
      return { ...common, kind: interactions.get(String(body.interaction)) ?? null };
    case "notice":
      return { ...common, name: body.name, level: body.level };
    case "compaction":
      return { ...common, trigger: body.trigger };
    case "boundary":
      return { ...common, kind: body.kind };
    case "plan_document":
      return { ...common, status: body.status };
    case "card":
      return { ...common, kind: body.kind };
    default:
      return common;
  }
}

/**
 * The final state as shape: the session's capabilities and withheld ones,
 * turns, items, interactions and pending inputs, and every field path.
 * Omit the version's support status and the `version_unknown` and
 * `untested_version` reasons. They describe what the bridge knows about the version.
 */
export function stateShape(state: SessionSnapshot | undefined): unknown {
  if (state === undefined) return null;
  const interactions = new Map(state.interactions.map((i) => [i.id, i.kind]));
  const turnIndex = new Map(state.turns.map((t, index) => [t.id, index]));
  const withheld = (state.session.withheld ?? [])
    .map(
      (w) =>
        `${w.capability}:${[...w.reasons]
          .filter((r) => r !== "version_unknown" && r !== "untested_version")
          .sort()
          .join("+")}`,
    )
    .sort();
  return {
    session: {
      presence: state.session.state.presence,
      activity: state.session.state.activity,
      capabilities: Object.keys(state.session.capabilities).sort(),
      withheld,
    },
    turns: state.turns.map((t) => ({ status: t.status, stop_reason: t.stop_reason ?? null })),
    items: state.items.map((item) => itemShape(item, turnIndex, interactions)),
    interactions: state.interactions.map((i) => ({
      kind: i.kind,
      state: i.state,
      options: i.options.map((o) => ({
        id: o.id,
        kind: o.kind ?? null,
        persists: o.persists === true,
        requires_text: (o as { requires_text?: boolean }).requires_text === true,
      })),
      questions: i.questions?.length ?? 0,
    })),
    inputs: state.inputs.map((i) => (i as { state?: string }).state ?? null),
    fields: [...new Set(fieldPaths(state))].sort(),
  };
}

/** What one screen snapshot parses to, with text left out except where option ids carry it. */
export interface ScreenShape {
  readonly recognized: boolean;
  readonly dialog?: {
    readonly kind: string;
    readonly rule: string;
    readonly options: readonly string[];
    readonly kinds: readonly (string | null)[];
    readonly questions: number;
    readonly selected?: string;
  };
  readonly input?: { readonly ready: boolean; readonly empty?: boolean; readonly suggestion: boolean };
  readonly busy?: boolean;
  readonly blocker?: string;
}

/** One parsed screen as shape; exported so the recognition predicate can be tested without an agent. */
export function screenShapeOf(state: ScreenState): ScreenShape {
  return fromScreenState(state);
}

function fromScreenState(state: ScreenState): ScreenShape {
  return {
    recognized: state.dialog !== undefined || state.input !== undefined || state.blocker !== undefined || state.busy !== undefined,
    ...(state.dialog === undefined
      ? {}
      : {
          dialog: {
            kind: state.dialog.kind,
            rule: state.dialog.rule,
            options: state.dialog.options.map((o) => o.id),
            kinds: state.dialog.options.map((o) => o.kind ?? null),
            questions: state.dialog.questions?.length ?? 0,
            ...(state.dialog.selected === undefined ? {} : { selected: state.dialog.selected }),
          },
        }),
    ...(state.input === undefined
      ? {}
      : { input: { ready: state.input.ready, ...(state.input.empty === undefined ? {} : { empty: state.input.empty }), suggestion: state.input.suggestion !== undefined } }),
    ...(state.busy === undefined ? {} : { busy: state.busy }),
    ...(state.blocker === undefined ? {} : { blocker: state.blocker.kind }),
  };
}

/** The screens of a fixture, parsed with its agent's rules; undefined when the form has no screen parser. */
export function screenShapes(adapter: AgentDefinition, fixture: Fixture): Map<string, ScreenShape> | undefined {
  const form = formOfSource(fixture.meta.source);
  const source = form === "terminal" ? adapter.forms.terminal?.sources.screen : undefined;
  if (form === undefined || source === undefined) return undefined;
  const parser = source.parser({ profile: resolveProfile(adapter, { form, agent_version: fixture.meta.agent_version }) });
  const out = new Map<string, ScreenShape>();
  for (const { name, screen } of fixture.screens) out.set(name, fromScreenState(parser.parse(screen)));
  return out;
}

/** What the bridge typed into the terminal, as key names and the text between them. */
export function terminalKeys(outputs: readonly BridgeOutput[]): string[] {
  const out: string[] = [];
  for (const output of outputs) {
    if (output.type !== "terminal_write") continue;
    out.push(keyTokens(latin1(output.bytes)));
  }
  return out;
}

/** Escape sequences as names, text as it is (written to the agent, so paths are scrubbed already). */
function keyTokens(text: string): string {
  return text
    .replace(/\x1b\[200~/g, "<paste>")
    .replace(/\x1b\[201~/g, "</paste>")
    .replace(/\x1b\[A/g, "<up>")
    .replace(/\x1b\[B/g, "<down>")
    .replace(/\x1b\[C/g, "<right>")
    .replace(/\x1b\[D/g, "<left>")
    .replace(/\x1b\[Z/g, "<shift-tab>")
    .replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, "<key>")
    .replace(/\x1b\][^\x07]*\x07/g, "<osc>")
    .replace(/\x1b/g, "<esc>")
    .replace(/\r/g, "<enter>")
    .replace(/\n/g, "<lf>")
    .replace(/\t/g, "<tab>")
    .replace(/\x03/g, "<ctrl-c>")
    .replace(/\x04/g, "<ctrl-d>")
    .replace(/\x15/g, "<ctrl-u>")
    .replace(/[\x00-\x1f\x7f]/g, (c) => `<0x${c.charCodeAt(0).toString(16).padStart(2, "0")}>`);
}

/** The options `--help` lists (`--foo`, `-f`), sorted and unique. */
export function helpFlags(text: string): string[] {
  const flags = new Set<string>();
  for (const line of text.split("\n")) {
    const match = /^\s{2,}((?:--?[A-Za-z0-9][^\s,=]*)(?:\s*,\s*--?[A-Za-z0-9][^\s,=]*)*)/.exec(line);
    if (match === null) continue;
    for (const token of match[1]!.split(/[,\s]+/)) {
      const flag = token.replace(/=.*$/, "");
      if (/^--?[A-Za-z0-9]/.test(flag)) flags.add(flag);
    }
  }
  return [...flags].sort();
}

/** The diagnostics a decoder gave on a fixture's raw records, as `code: message`. */
export function decodeDiagnostics(adapter: AgentDefinition, fixture: Fixture): string[] {
  const form = formOfSource(fixture.meta.source);
  const facet = form === undefined ? undefined : adapter.forms[form];
  if (form === undefined || facet === undefined) return [];
  const profile = resolveProfile(adapter, { form, agent_version: fixture.meta.agent_version });
  const decoder = facet.decoder({ profile, name: decoderName(adapter, form) });
  const diagnostics: Diagnostic[] = [];
  runDecoder(
    decoder,
    fixture.raw,
    (output) => {
      diagnostics.push(...(output.diagnostics ?? []));
    },
    { drain: true },
  );
  return [...new Set(diagnostics.map((d) => `${d.code}: ${d.message}`))];
}
