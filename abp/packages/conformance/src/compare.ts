/** JSON with object keys sorted and byte arrays spelled out, for order-insensitive comparison. */
export function canonical(value: unknown): string {
  return JSON.stringify(normalize(value));
}

function normalize(value: unknown): unknown {
  if (value instanceof Uint8Array) return { bytes: [...value] };
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = normalize(v);
    }
    return out;
  }
  return value;
}

/** One difference between what was produced and what was expected. */
export interface Mismatch {
  /** What was compared (`items`, `raw.jsonl`, `state`, …). */
  readonly what: string;
  /** Position in a list, when comparing lists. */
  readonly index?: number;
  /** Expected value; absent when something extra was produced. */
  readonly expected?: unknown;
  /** Produced value; absent when something expected is missing. */
  readonly actual?: unknown;
}

/** Compares two lists position by position. */
export function compareLists(what: string, actual: readonly unknown[], expected: readonly unknown[]): Mismatch[] {
  const out: Mismatch[] = [];
  for (let index = 0; index < Math.max(actual.length, expected.length); index++) {
    const a = actual[index];
    const e = expected[index];
    if (canonical(a) === canonical(e)) continue;
    out.push({ what, index, ...(e === undefined ? {} : { expected: e }), ...(a === undefined ? {} : { actual: a }) });
  }
  return out;
}

/** Result of one check. */
export type Outcome = { readonly kind: "pass" } | { readonly kind: "fail"; readonly mismatches: readonly Mismatch[] } | { readonly kind: "skip"; readonly reason: string };

export function outcome(mismatches: readonly Mismatch[]): Outcome {
  return mismatches.length === 0 ? { kind: "pass" } : { kind: "fail", mismatches };
}
