import * as z from "zod";

import { isJsonObject, type JsonObject, jsonEqual } from "./json.js";

/** Parameters of a capability. Empty when the capability has none. */
export type CapabilityParams = JsonObject;

/**
 * Capability map as sent on the wire: key `capability.id@major`, value the
 * parameter object (`{}` when there are none). A capability that is not
 * supported is absent.
 */
export type Capabilities = Record<string, CapabilityParams>;

/** A parsed capability key. */
export interface CapabilityKey {
  /** Capability id without the major version, for example `session.steering`. */
  readonly id: string;
  /** Major version, at least 1. */
  readonly major: number;
}

/** Regular expression for the wire form of a capability key. */
export const CAPABILITY_KEY_PATTERN = "^_?[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)*@[1-9][0-9]*$";

const KEY_RE = new RegExp(CAPABILITY_KEY_PATTERN);
const ID_RE = /^_?[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const MAX_MAJOR = 0xffff_ffff;

/** Parses `capability.id@major`; `undefined` when malformed. */
export function parseCapabilityKey(key: string): CapabilityKey | undefined {
  if (!KEY_RE.test(key)) return undefined;
  const at = key.lastIndexOf("@");
  const major = Number(key.slice(at + 1));
  if (!Number.isSafeInteger(major) || major > MAX_MAJOR) return undefined;
  return { id: key.slice(0, at), major };
}

/** Formats a capability key. `undefined` when `id` or `major` is invalid. */
export function capabilityKey(id: string, major: number): string | undefined {
  if (!ID_RE.test(id) || !Number.isInteger(major) || major < 1 || major > MAX_MAJOR) return undefined;
  return `${id}@${major}`;
}

/** Keeps only well-formed entries (valid key, object value) and sorts by key. */
export function normalizeCapabilities(raw: Record<string, unknown>): Capabilities {
  const out: Capabilities = {};
  for (const key of Object.keys(raw).sort()) {
    const value = raw[key];
    if (parseCapabilityKey(key) && isJsonObject(value)) out[key] = value;
  }
  return out;
}

/**
 * Capability map schema. Parsing is tolerant: entries with malformed keys or
 * non-object values are dropped instead of failing the whole message.
 */
export const CapabilitiesSchema = z
  .codec(z.record(z.string(), z.unknown()), z.record(z.string(), z.record(z.string(), z.unknown())) as z.ZodType<Capabilities, Capabilities>, {
    decode: (raw) => normalizeCapabilities(raw),
    encode: (capabilities) => capabilities,
  })
  .meta({
    description: "Capability map. Key `capability.id@major`, value the parameter object (`{}` when there are none). Unsupported capabilities are absent. Receivers drop malformed entries.",
    propertyNames: { pattern: CAPABILITY_KEY_PATTERN },
    additionalProperties: { type: "object" },
  });

/** Parameters of `id@major`, if supported. */
export function capabilityParams(capabilities: Capabilities, id: string, major: number): CapabilityParams | undefined {
  const key = `${id}@${major}`;
  return Object.hasOwn(capabilities, key) ? capabilities[key] : undefined;
}

/** Whether `id@major` is supported. */
export function supports(capabilities: Capabilities, id: string, major: number): boolean {
  return capabilityParams(capabilities, id, major) !== undefined;
}

/**
 * Keeps only the capabilities that `ceiling` also has. Parameters come from
 * `capabilities`; refining parameters is the capability card's business.
 */
export function narrowCapabilities(capabilities: Capabilities, ceiling: Capabilities): Capabilities {
  const out: Capabilities = {};
  for (const key of Object.keys(capabilities).sort()) {
    if (Object.hasOwn(ceiling, key)) out[key] = capabilities[key]!;
  }
  return out;
}

/**
 * The first capability in `capabilities` that `ceiling` lacks, or
 * `undefined`. A session may narrow what its adapter profile allows, never
 * widen it.
 */
export function widenedCapability(capabilities: Capabilities, ceiling: Capabilities): string | undefined {
  return Object.keys(capabilities)
    .sort()
    .find((key) => !Object.hasOwn(ceiling, key));
}

/** Whether two capability maps have the same keys and parameters. */
export function sameCapabilities(a: Capabilities, b: Capabilities): boolean {
  return jsonEqual(normalizeCapabilities(a), normalizeCapabilities(b));
}
