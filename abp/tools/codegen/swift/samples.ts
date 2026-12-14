/**
 * Sample values for every schema, for the round-trip tests of generated
 * types. Each sample is made from the JSON Schema, then parsed by the zod
 * schema it was generated from: the parse must succeed, and its JSON form
 * is what a generated type must write back (defaults filled in, unknown
 * members dropped, unknown variants and values kept).
 *
 * Per schema: every variant of a union with all fields and with the
 * required ones only; for objects, an unknown member besides; for open
 * enums, an unknown value; for unions that keep unknown variants, an
 * unknown variant and a known one that does not parse.
 */
import { canonicalJson, jsonEqual } from "@agent-bridge/protocol";

import { isOpenEnum, list, obj, refName, requiredNames, type Schema, str } from "./schema.js";

/** One sample: what is decoded, and what encoding must give when it differs. */
export interface Sample {
  readonly what: string;
  readonly input: unknown;
  readonly output?: unknown;
}

type Mode = "full" | "min";

/** A JSON value with every kind in it. */
const ANY_JSON = { text: "x", number: 1.5, list: [1, true, null], nested: { ok: false } };

/** Keys that match the patterns used for `propertyNames`. */
function keyFor(schema: Schema): string {
  const pattern = str(obj(schema.propertyNames)?.pattern);
  for (const candidate of ["key", "_atrium", "session.prompt@1"]) if (pattern === undefined || new RegExp(pattern).test(candidate)) return candidate;
  throw new Error(`no key for ${pattern}`);
}

export class SampleMaker {
  readonly #schemas: ReadonlyMap<string, Schema>;

  constructor(schemas: ReadonlyMap<string, Schema>) {
    this.#schemas = schemas;
  }

  #resolve(schema: Schema): Schema {
    const ref = refName(schema);
    if (ref === undefined) return schema;
    const out = this.#schemas.get(ref);
    if (!out) throw new Error(`no schema ${ref}`);
    return out;
  }

  /** The options of a union, `undefined` for other schemas; `null` options left out. */
  #options(schema: Schema): Schema[] | undefined {
    const options = list(schema.anyOf ?? schema.oneOf).filter((o) => o.type !== "null");
    // An object can require exactly one of several fields. Each example
    // needs the shared members too, with the other alternatives omitted.
    const properties = obj(schema.properties);
    if (properties && schema.oneOf) {
      const exclusive = new Set(options.flatMap(requiredNames));
      return options.map((option) => ({
        type: "object",
        properties: Object.fromEntries(Object.entries(properties).filter(([key]) => !exclusive.has(key) || requiredNames(option).includes(key))),
        required: [...requiredNames(schema), ...requiredNames(option)],
      }));
    }
    return options.length > 0 ? options : undefined;
  }

  /** A value of `schema`. */
  value(schema: Schema, mode: Mode, depth = 0): unknown {
    const ref = refName(schema);
    if (ref !== undefined) {
      if (ref === "JsonValue") return mode === "full" ? ANY_JSON : "x";
      if (ref === "JsonObject") return mode === "full" ? { a: ANY_JSON } : {};
      return this.value(this.#resolve(schema), depth > 6 ? "min" : mode, depth + 1);
    }
    const options = this.#options(schema);
    if (options) return this.value(options[0]!, mode, depth + 1);
    if (Array.isArray(schema.type)) return this.value({ ...schema, type: schema.type.find((t) => t !== "null") }, mode, depth);
    if (schema.const !== undefined) return schema.const;
    switch (schema.type) {
      case "string": {
        if (Array.isArray(schema.enum)) return schema.enum[0];
        if (Array.isArray(schema.examples)) return mode === "full" ? schema.examples[0] : schema.examples[schema.examples.length - 1];
        if (schema.format === "date-time") return mode === "full" ? "2026-01-02T03:04:05.678Z" : "2026-01-02T03:04:05Z";
        if (schema.contentEncoding === "base64") return "AAEC/w==";
        const min = typeof schema.minLength === "number" ? schema.minLength : 0;
        return "text".padEnd(min, "x");
      }
      case "integer":
      case "number": {
        const min = typeof schema.minimum === "number" ? schema.minimum : typeof schema.exclusiveMinimum === "number" ? schema.exclusiveMinimum + 1 : undefined;
        const max = typeof schema.maximum === "number" ? schema.maximum : undefined;
        let n = schema.type === "number" ? 2.5 : 2;
        if (min !== undefined && n < min) n = min;
        if (max !== undefined && n > max) n = max;
        return n;
      }
      case "boolean":
        return mode === "full";
      case "array": {
        if (mode === "full" && Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
        if (schema.items === false) return list(schema.prefixItems).map((item) => this.value(item, mode, depth + 1));
        const min = typeof schema.minItems === "number" ? schema.minItems : 0;
        const count = mode === "full" ? Math.max(1, min) : min;
        return Array.from({ length: count }, () => this.value(obj(schema.items)!, mode, depth + 1));
      }
      case "object":
        return this.#object(schema, mode, depth);
      case undefined:
        return mode === "full" ? ANY_JSON : null;
      default:
        throw new Error(`no sample for ${JSON.stringify(schema).slice(0, 200)}`);
    }
  }

  #object(schema: Schema, mode: Mode, depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const properties = obj(schema.properties);
    const required = new Set(requiredNames(schema));
    if (properties) {
      for (const [key, value] of Object.entries(properties)) {
        if (mode === "full" || required.has(key)) out[key] = this.value(obj(value)!, mode, depth + 1);
      }
    }
    const extra = obj(schema.additionalProperties);
    if (extra && (mode === "full" || !properties)) {
      const key = properties ? "extra_member" : keyFor(schema);
      out[key] = extra.type === "object" && !extra.properties ? {} : this.value(extra, mode, depth + 1);
    }
    return out;
  }

  /** The inputs to try for a top-level schema. */
  inputs(name: string, schema: Schema): Omit<Sample, "output">[] {
    const out: Omit<Sample, "output">[] = [];
    const options = this.#options(schema);
    if (options && schema.$ref === undefined && name !== "JsonValue") {
      options.forEach((option, index) => {
        const resolved = this.#resolve(option);
        const nested = this.#options(resolved);
        // A union of a known union and a catch-all: every known variant.
        const variants = nested ? nested : [resolved];
        variants.forEach((v, j) => {
          const label = nested ? `${index}.${j}` : String(index);
          out.push({ what: `option ${label}, all fields`, input: this.value(v, "full") });
          out.push({ what: `option ${label}, required fields`, input: this.value(v, "min") });
        });
      });
      const catchAll = options.map((o) => this.#resolve(o)).find((o) => obj(o.additionalProperties) && obj(o.properties));
      if (catchAll) {
        const tag = Object.keys(obj(catchAll.properties)!)[0]!;
        out.push({ what: "unknown variant", input: { [tag]: "_atrium_future", payload: ANY_JSON } });
        const first = this.#options(this.#resolve(options[0]!)) ?? [this.#resolve(options[0]!)];
        const known = obj(obj(first[0]!.properties)?.[tag])?.const;
        if (typeof known === "string" && requiredNames(first[0]!).length > 1) out.push({ what: "known variant that does not parse", input: { [tag]: known } });
      }
      return out;
    }
    const full = this.value(schema, "full");
    out.push({ what: "all fields", input: full });
    out.push({ what: "required fields", input: this.value(schema, "min") });
    if (schema.type === "object" && obj(schema.properties) && !obj(schema.additionalProperties)) {
      out.push({ what: "an unknown member", input: { ...(full as object), atrium_unknown_member: [1, 2] } });
    }
    if (isOpenEnum(schema)) out.push({ what: "an unknown value", input: "_atrium_future" });
    return out;
  }
}

/** What the samples need of a zod schema. */
export interface ZodLike {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false; error: { message: string } };
  encode(value: never): unknown;
}

/** The JSON form of what zod parsed. */
function jsonForm(schema: ZodLike, parsed: unknown): unknown {
  return JSON.parse(JSON.stringify(schema.encode(parsed as never)));
}

/** Samples for every named schema, checked against zod. */
export function makeSamples(schemas: ReadonlyMap<string, Schema>, zod: Readonly<Record<string, ZodLike>>): Record<string, Sample[]> {
  const maker = new SampleMaker(schemas);
  const out: Record<string, Sample[]> = {};
  for (const name of [...schemas.keys()].sort()) {
    const schema = zod[name];
    if (!schema) throw new Error(`no zod schema ${name}`);
    const samples: Sample[] = [];
    const seen = new Set<string>();
    for (const { what, input } of maker.inputs(name, schemas.get(name)!)) {
      const key = canonicalJson(input);
      if (seen.has(key)) continue;
      seen.add(key);
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new Error(`${name} (${what}): the sample does not parse: ${parsed.error.message}\n${key}`);
      const output = jsonForm(schema, parsed.data);
      samples.push(jsonEqual(output, input) ? { what, input } : { what, input, output });
    }
    out[name] = samples;
  }
  return out;
}
