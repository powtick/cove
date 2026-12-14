/**
 * Reads the JSON Schema in `schema/` into a small model of Swift
 * declarations. It knows the patterns ABP's schemas use and nothing more;
 * a pattern it does not know is an error, so a new one gets a rule instead
 * of a guess.
 */

import { type ArrayRule, arrayRules, type ForbiddenField, forbiddenFields, isOpenEnum, list, num, obj, refName, requiredNames, type Schema, str } from "./schema.js";

/** The Swift type of a value. */
export type Ty =
  | { readonly t: "string"; readonly minLength?: number; readonly maxLength?: number }
  | { readonly t: "bool"; readonly literal?: boolean }
  | { readonly t: "int"; readonly bounds: Bounds }
  | { readonly t: "double"; readonly bounds: Bounds }
  | { readonly t: "timestamp" }
  | { readonly t: "bytes" }
  | { readonly t: "json" }
  | { readonly t: "array"; readonly of: Ty; readonly minItems?: number; readonly maxItems?: number; readonly rules: readonly ArrayRule[] }
  | { readonly t: "map"; readonly of: Ty }
  | { readonly t: "ref"; readonly name: string };

export interface Bounds {
  readonly min?: number;
  readonly max?: number;
  readonly exclusiveMin?: number;
}

/**
 * How a field is present:
 * - `required`: always there;
 * - `optional`: may be absent (`T?`);
 * - `patch`: may be absent or `null` (`Patch<T>`);
 * - `nullable`: always there, may be `null` (`T?`, written as `null`);
 * - `default`: may be absent, then `def` (`T`, always written).
 */
export type Presence = "required" | "optional" | "patch" | "nullable" | "default";

export interface Field {
  readonly json: string;
  readonly swift: string;
  readonly doc?: string;
  readonly ty: Ty;
  readonly presence: Presence;
  readonly def?: unknown;
}

/** What a variant of a tagged union carries. */
export type Payload = { readonly k: "none" } | { readonly k: "direct"; readonly field: Field; readonly label?: string } | { readonly k: "struct"; readonly type: string };

export interface Variant {
  readonly tag: string;
  readonly case: string;
  readonly doc?: string;
  readonly payload: Payload;
}

/** An option of an untagged union. */
export interface UntaggedOption {
  readonly case: string;
  readonly ty: Ty;
  /** For an inline object with one member: that member, carried as the case's value. */
  readonly member?: Field;
  /** For a string `const` option: the exact string literal carried without an associated value. */
  readonly literal?: string;
}

export type Decl =
  | {
      readonly k: "struct";
      readonly name: string;
      readonly doc?: string;
      readonly fields: readonly Field[];
      /** An object's oneOf branches each require one of these optional fields. */
      readonly exclusive?: readonly string[];
      readonly forbidden: readonly ForbiddenField[];
      /** Members not listed are kept here (`additionalProperties`). */
      readonly catchall?: Ty;
      /** For a variant of a tagged union: the tag it writes. */
      readonly tag?: { readonly json: string; readonly value: string };
      readonly nested: Decl[];
    }
  | {
      readonly k: "union";
      readonly name: string;
      readonly doc?: string;
      readonly tag: string;
      readonly variants: readonly Variant[];
      /** A known variant that does not decode is kept as `.unknown` (the schema has a catch-all variant). */
      readonly fallback: boolean;
      readonly nested: Decl[];
    }
  | { readonly k: "untagged"; readonly name: string; readonly doc?: string; readonly options: readonly UntaggedOption[]; readonly nested: Decl[] }
  | { readonly k: "open"; readonly name: string; readonly doc?: string; readonly values: readonly string[]; readonly fallback?: string }
  | { readonly k: "closed"; readonly name: string; readonly doc?: string; readonly values: readonly string[] }
  | { readonly k: "alias"; readonly name: string; readonly doc?: string; readonly target: string };

/** Schemas with a hand-written Swift type, and its name. */
const HAND_WRITTEN: Readonly<Record<string, string>> = {
  JsonValue: "JSONValue",
  JsonObject: "JSONObject",
  Capabilities: "Capabilities",
};

/** Names a generated type may not take: Swift and Foundation types used by generated code, and the kit's own. */
const RESERVED = new Set([
  "Any",
  "AnyCodingKey",
  "AnyObject",
  "Array",
  "Bool",
  "Character",
  "Codable",
  "CodingKey",
  "CodingKeys",
  "Data",
  "Date",
  "Decoder",
  "DecodingError",
  "Dictionary",
  "Double",
  "Encoder",
  "EncodingError",
  "Equatable",
  "Error",
  "Float",
  "Hashable",
  "Int",
  "JSONObject",
  "JSONValue",
  "Never",
  "Optional",
  "Patch",
  "Protocol",
  "Result",
  "Self",
  "Sendable",
  "Set",
  "String",
  "Timestamp",
  "Type",
  "URL",
  "UUID",
  "Void",
  "Capabilities",
  "CapabilityKey",
  "SchemaCheck",
]);

/**
 * Names for nested types whose natural name is taken and the rules in
 * `#nestedName` would give an awkward one, by enclosing path and wanted name.
 */
const NESTED_NAMES: Readonly<Record<string, string>> = {
  "ScreenSnapshot.Cursor": "CursorPosition",
  "ToolContent.Item": "Match",
  "HookDecision.Allow.Answer": "QuestionAnswer",
  "TerminalQuirks.Answer": "AnswerMode",
};

const SWIFT_KEYWORDS = new Set([
  "associatedtype",
  "class",
  "deinit",
  "enum",
  "extension",
  "fileprivate",
  "func",
  "import",
  "init",
  "inout",
  "internal",
  "let",
  "open",
  "operator",
  "private",
  "precedencegroup",
  "protocol",
  "public",
  "rethrows",
  "static",
  "struct",
  "subscript",
  "typealias",
  "var",
  "break",
  "case",
  "catch",
  "continue",
  "default",
  "defer",
  "do",
  "else",
  "fallthrough",
  "for",
  "guard",
  "if",
  "in",
  "repeat",
  "return",
  "throw",
  "switch",
  "where",
  "while",
  "as",
  "false",
  "is",
  "nil",
  "self",
  "Self",
  "super",
  "throws",
  "true",
  "try",
  "Any",
  "Type",
]);

/** Words written in capitals inside a name, as Swift writes initialisms (`inputID`, `hookURL`). */
const INITIALISMS = new Set(["abp", "http", "id", "mcp", "url"]);

function words(name: string): string[] {
  const out = name.split(/[^A-Za-z0-9]+/).filter((w) => w.length > 0);
  if (out.length === 0 || /^[0-9]/.test(out[0]!)) throw new Error(`cannot name ${JSON.stringify(name)}`);
  return out;
}

const capital = (word: string) => (INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1));

/** `has_more_before` → `hasMoreBefore`, `session/set_meta` → `sessionSetMeta`, `input_id` → `inputID`. */
export function camel(name: string): string {
  return words(name)
    .map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : capital(w)))
    .join("");
}

/** `user_message` → `UserMessage`, `hook_http` → `HookHTTP`. */
export function pascal(name: string): string {
  return words(name).map(capital).join("");
}

/** An identifier, in backticks when it is a keyword. */
export function ident(name: string): string {
  return SWIFT_KEYWORDS.has(name) ? `\`${name}\`` : name;
}

/** `entries` → `entry`, `matches` → `match`, `tasks` → `task`. */
function singular(name: string): string {
  if (/ies$/.test(name)) return `${name.slice(0, -3)}y`;
  if (/(ch|sh|x|ss)es$/.test(name)) return name.slice(0, -2);
  if (/[^s]s$/.test(name)) return name.slice(0, -1);
  return name;
}

/** The fallback an open enum's description names ("Unknown values are treated as `x`."). */
function openFallback(description: string | undefined): string | undefined {
  return description?.match(/Unknown values are treated as `([^`]+)`\./)?.[1];
}

function isNull(schema: Schema): boolean {
  return schema.type === "null";
}

/** `{ anyOf: [X, null] }` or `{ type: [T, "null"] }`: the non-null part. */
function nonNull(schema: Schema): Schema | undefined {
  const options = list(schema.anyOf ?? schema.oneOf);
  if (options.length === 2 && options.some(isNull)) {
    const inner = options.find((o) => !isNull(o))!;
    return schema.description === undefined || inner.description !== undefined ? inner : { ...inner, description: schema.description };
  }
  if (Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes("null")) {
    return { ...schema, type: schema.type.find((t) => t !== "null") };
  }
  return undefined;
}

function bounds(schema: Schema): Bounds {
  const out: { min?: number; max?: number; exclusiveMin?: number } = {};
  const min = num(schema.minimum);
  const max = num(schema.maximum);
  const exclusiveMin = num(schema.exclusiveMinimum);
  if (min !== undefined) out.min = min;
  if (max !== undefined) out.max = max;
  if (exclusiveMin !== undefined) out.exclusiveMin = exclusiveMin;
  return out;
}

/** Where a nested declaration goes, and the names already taken around it. */
interface Scope {
  /** Swift path of the enclosing type (`ItemBody.UserMessage`). */
  readonly path: string;
  readonly nested: Decl[];
}

export interface ModelOptions {
  /**
   * Read-only schemas from another module (such as `AgentBridgeKit`) that `$ref`s
   * may point to without emitting Swift declarations for them.
   */
  readonly external?: ReadonlyMap<string, Schema>;
}

/** Builds the declarations for every schema file. */
export class Model {
  readonly #schemas: ReadonlyMap<string, Schema>;
  readonly #external: ReadonlyMap<string, Schema>;
  /** Swift names of the top-level types. */
  readonly #topLevel = new Set<string>();
  /** Swift names of external types (so nested types do not shadow imported names). */
  readonly #externalTopLevel = new Set<string>();
  /** `KnownEvent` → `Event`: known halves of known-or-unknown unions, which the union absorbs. */
  readonly #absorbed = new Map<string, string>();
  /** The known-or-unknown pair of each schema that has one. */
  readonly #pairs = new Map<string, { known: string; unknown: string }>();
  /** Declarations by Swift name, top-level first; nested ones by path. */
  readonly #decls = new Map<string, Decl>();
  readonly decls: Decl[] = [];

  constructor(schemas: ReadonlyMap<string, Schema>, options: ModelOptions = {}) {
    this.#schemas = schemas;
    this.#external = options.external ?? new Map();
    for (const name of schemas.keys()) this.#topLevel.add(Model.swiftName(name));
    for (const name of this.#external.keys()) this.#externalTopLevel.add(Model.swiftName(name));
    for (const [name, schema] of schemas) {
      const pair = this.#knownUnknown(schema);
      if (pair) {
        this.#pairs.set(name, pair);
        this.#absorbed.set(pair.known, name);
      }
    }
    for (const [name, schema] of [...schemas].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (HAND_WRITTEN[name] !== undefined) continue;
      const decl = this.#top(name, schema);
      this.decls.push(decl);
      this.#decls.set(decl.name, decl);
    }
  }

  /** The Swift name of a schema. */
  static swiftName(name: string): string {
    return HAND_WRITTEN[name] ?? name;
  }

  /** The schema of a file. */
  schema(name: string): Schema {
    const schema = this.#schemas.get(name) ?? this.#external.get(name);
    if (!schema) throw new Error(`no schema ${name}`);
    return schema;
  }

  /** The top-level declaration of a schema, if generated. */
  decl(name: string): Decl | undefined {
    return this.#decls.get(Model.swiftName(name));
  }

  /** Finds a declaration by its Swift path (`ItemBody.UserMessage`). */
  find(path: string): Decl | undefined {
    let decl = this.#decls.get(path.split(".")[0]!);
    for (const part of path.split(".").slice(1)) {
      if (!decl || !("nested" in decl)) return undefined;
      decl = decl.nested.find((d) => d.name === part);
    }
    return decl;
  }

  #top(name: string, schema: Schema): Decl {
    const swift = Model.swiftName(name);
    const doc = str(schema.description);
    const absorbedBy = this.#absorbed.get(name);
    if (absorbedBy !== undefined) return { k: "alias", name: swift, ...(doc ? { doc } : {}), target: Model.swiftName(absorbedBy) };
    const scope: Scope = { path: "", nested: [] };
    const pair = this.#pairs.get(name);
    if (pair) {
      const known = this.schema(pair.known);
      const discriminator = this.#discriminator(list(known.anyOf ?? known.oneOf));
      if (!discriminator) throw new Error(`${name}: ${pair.known} has no tag`);
      return this.#union(swift, scope, { ...discriminator, fallback: true }, doc);
    }
    if (schema.type === "object" && schema.properties === undefined) {
      const ty = this.#ty(schema, scope, swift);
      if (ty.t === "map" || ty.t === "ref") return { k: "alias", name: swift, ...(doc ? { doc } : {}), target: tyName(ty) };
    }
    const decl = this.#declFor(swift, schema, scope);
    if (decl) return decl;
    const ty = this.#ty(schema, scope, swift);
    if (scope.nested.length === 0) return { k: "alias", name: swift, ...(doc ? { doc } : {}), target: tyName(ty) };
    throw new Error(`${name}: a top-level schema must be an object, an enum or a union`);
  }

  /** `anyOf: [KnownX, UnknownX]`: the known tagged union and the verbatim fallback. */
  #knownUnknown(schema: Schema): { known: string; unknown: string } | undefined {
    const options = list(schema.anyOf);
    if (options.length !== 2) return undefined;
    const known = refName(options[0]!);
    const unknown = refName(options[1]!);
    if (known === undefined || unknown === undefined) return undefined;
    const k = this.#schemas.get(known);
    const u = this.#schemas.get(unknown);
    if (!k || !u || !Array.isArray(k.oneOf) || !obj(u.additionalProperties)) return undefined;
    return { known, unknown };
  }

  /** A declaration for an object, enum or union schema; `undefined` for other shapes. */
  #declFor(name: string, schema: Schema, scope: Scope): Decl | undefined {
    const doc = str(schema.description);
    const docPart = doc ? { doc } : {};
    if (schema.type === "string" && Array.isArray(schema.enum)) return { k: "closed", name, ...docPart, values: schema.enum as string[] };
    if (schema.type === "string" && typeof schema.const === "string") return { k: "closed", name, ...docPart, values: [schema.const] };
    if (isOpenEnum(schema)) {
      const fallback = openFallback(doc);
      return { k: "open", name, ...docPart, values: schema.examples as string[], ...(fallback ? { fallback } : {}) };
    }
    if (schema.type === "object" && obj(schema.properties)) return this.#struct(name, schema, scope);
    const options = list(schema.anyOf ?? schema.oneOf);
    if (options.length > 0 && !nonNull(schema)) {
      const discriminator = this.#discriminator(options);
      if (discriminator) return this.#union(name, scope, discriminator, doc);
      return this.#untagged(name, schema, scope, doc);
    }
    return undefined;
  }

  #struct(name: string, schema: Schema, scope: Scope, tag?: { json: string; value: string }): Decl {
    const path = scope.path === "" ? name : `${scope.path}.${name}`;
    const inner: Scope = { path, nested: [] };
    const required = new Set(requiredNames(schema));
    const properties = obj(schema.properties) ?? {};
    const fields: Field[] = [];
    for (const [json, value] of Object.entries(properties)) {
      if (tag && json === tag.json) continue;
      fields.push(this.#field(json, obj(value)!, required.has(json), inner));
    }
    const extra = obj(schema.additionalProperties);
    const doc = str(schema.description);
    const exclusive = list(schema.oneOf).map((option) => {
      const keys = requiredNames(option);
      const field = fields.find((f) => f.json === keys[0]);
      if (keys.length !== 1 || field?.presence !== "optional") throw new Error(`${path}: expected one optional field per oneOf branch`);
      return field.swift;
    });
    return {
      k: "struct",
      name,
      ...(doc ? { doc } : {}),
      fields,
      forbidden: forbiddenFields(schema, path),
      ...(exclusive.length ? { exclusive } : {}),
      ...(extra ? { catchall: this.#ty(extra, inner, "Extra") } : {}),
      ...(tag ? { tag } : {}),
      nested: inner.nested,
    };
  }

  #field(json: string, schema: Schema, required: boolean, scope: Scope): Field {
    const swift = camel(json);
    const inner = nonNull(schema);
    const doc = str(schema.description) ?? (inner ? str(inner.description) : undefined);
    const docPart = doc ? { doc } : {};
    if (inner) {
      return { json, swift, ...docPart, ty: this.#ty(inner, scope, pascal(json)), presence: required ? "nullable" : "patch" };
    }
    const ty = this.#ty(schema, scope, pascal(json));
    if ("default" in schema) {
      if (required) throw new Error(`${scope.path}.${json}: a required field with a default`);
      return { json, swift, ...docPart, ty, presence: "default", def: schema.default };
    }
    return { json, swift, ...docPart, ty, presence: required ? "required" : "optional" };
  }

  /** The type of a value; inline objects, enums and unions become nested declarations named `name`. */
  #ty(schema: Schema, scope: Scope, name: string): Ty {
    const ref = refName(schema);
    if (ref !== undefined) {
      if (ref === "JsonValue") return { t: "json" };
      const absorbed = this.#absorbed.get(ref);
      return { t: "ref", name: Model.swiftName(absorbed ?? ref) };
    }
    if (nonNull(schema)) throw new Error(`${scope.path}.${name}: a nullable value outside a field`);
    const type = schema.type;
    if (type === "string" && (Array.isArray(schema.enum) || isOpenEnum(schema) || typeof schema.const === "string")) {
      return this.#nested(name, schema, scope);
    }
    if (type === "string") {
      if (schema.contentEncoding === "base64") return { t: "bytes" };
      if (schema.format === "date-time") return { t: "timestamp" };
      const minLength = num(schema.minLength);
      const maxLength = num(schema.maxLength);
      return {
        t: "string",
        ...(minLength === undefined ? {} : { minLength }),
        ...(maxLength === undefined ? {} : { maxLength }),
      };
    }
    if (type === "boolean") return typeof schema.const === "boolean" ? { t: "bool", literal: schema.const } : { t: "bool" };
    if (type === "integer") return { t: "int", bounds: bounds(schema) };
    if (type === "number") return { t: "double", bounds: bounds(schema) };
    if (type === "array") {
      let items = obj(schema.items);
      let minItems = num(schema.minItems);
      let maxItems = num(schema.maxItems);
      if (!items) {
        // Homogeneous fixed-length tuple (`z.tuple([T, T, ...])` → `prefixItems` + `items: false`).
        const prefix = list(schema.prefixItems);
        if (prefix.length > 0 && prefix.every((p) => JSON.stringify(p) === JSON.stringify(prefix[0]))) {
          items = prefix[0];
          if (minItems === undefined) minItems = prefix.length;
          if (maxItems === undefined && schema.items === false) maxItems = prefix.length;
        }
      }
      if (!items) throw new Error(`${scope.path}.${name}: an array without items`);
      const of = this.#ty(items, scope, singular(name));
      return {
        t: "array",
        of,
        rules: arrayRules(schema, name),
        ...(minItems === undefined ? {} : { minItems }),
        ...(maxItems === undefined ? {} : { maxItems }),
      };
    }
    if (type === "object") {
      if (obj(schema.properties)) return this.#nested(name, schema, scope);
      const extra = obj(schema.additionalProperties);
      // `{ type: "object" }` alone, or with `additionalProperties: { type: "object" }`: objects of any JSON.
      if (!extra || (extra.type === "object" && extra.properties === undefined && extra.additionalProperties === undefined)) {
        return extra ? { t: "map", of: { t: "ref", name: "JSONObject" } } : { t: "ref", name: "JSONObject" };
      }
      return { t: "map", of: this.#ty(extra, scope, singular(name)) };
    }
    if (list(schema.anyOf ?? schema.oneOf).length > 0) return this.#nested(name, schema, scope);
    if (type === undefined && Object.keys(schema).every((k) => k === "description")) return { t: "json" };
    throw new Error(`${scope.path}.${name}: no rule for ${JSON.stringify(schema).slice(0, 200)}`);
  }

  /** Adds a nested declaration to `scope` and returns a reference to it. */
  #nested(wanted: string, schema: Schema, scope: Scope): Ty {
    const name = this.#nestedName(wanted, scope);
    const decl = this.#declFor(name, schema, scope);
    if (!decl) throw new Error(`${scope.path}.${wanted}: no rule for ${JSON.stringify(schema).slice(0, 200)}`);
    scope.nested.push(decl);
    return { t: "ref", name: scope.path === "" ? name : `${scope.path}.${name}` };
  }

  /**
   * A nested type's name: `wanted`, unless that is a top-level type, a Swift
   * type, an enclosing type or a sibling. Then: {@link NESTED_NAMES} when it
   * names one; for a field, `ErrorInfo` for `Error` and the enclosing type's
   * last word before `Type` (`FormField.FieldType`); else that word after it
   * (`ToolContent.CommandContent`, `ItemBody.ErrorBody`).
   */
  #nestedName(wanted: string, scope: Scope, variant = false): string {
    const enclosing = scope.path.split(".");
    const taken = (n: string) => this.#topLevel.has(n) || this.#externalTopLevel.has(n) || RESERVED.has(n) || enclosing.includes(n) || scope.nested.some((d) => d.name === n);
    const chosen = NESTED_NAMES[`${scope.path}.${wanted}`];
    if (chosen !== undefined) {
      if (taken(chosen)) throw new Error(`${scope.path}: ${chosen} is taken`);
      return chosen;
    }
    if (!taken(wanted)) return wanted;
    const last = enclosing[enclosing.length - 1] ?? "";
    const word = last.match(/[A-Z][a-z0-9]*$/)?.[0] ?? last;
    const candidates = variant || (wanted !== "Error" && wanted !== "Type") ? [`${wanted}${word}`, `${wanted}${last}`] : wanted === "Error" ? ["ErrorInfo"] : [`${word}Type`, `${last}Type`];
    for (const candidate of candidates) if (!taken(candidate)) return candidate;
    throw new Error(`${scope.path}: no free name for ${wanted}`);
  }

  /**
   * The tag of a union: a member every object option holds as a distinct
   * string `const`. `fallback` when the last option is a catch-all with that
   * member as a plain string. Returns the options with their `$ref`s resolved.
   */
  #discriminator(options: readonly Schema[]): { tag: string; fallback: boolean; options: Schema[] } | undefined {
    const resolved = options.map((o) => {
      const ref = refName(o);
      return ref === undefined ? o : this.schema(ref);
    });
    const last = resolved[resolved.length - 1]!;
    const lastProps = obj(last.properties);
    const catchAll = obj(last.additionalProperties) !== undefined && lastProps !== undefined;
    const tagged = catchAll ? resolved.slice(0, -1) : resolved;
    const first = obj(tagged[0]?.properties);
    if (!first || tagged.length === 0) return undefined;
    for (const key of Object.keys(first)) {
      const values = tagged.map((o) => str(obj(obj(o.properties)?.[key])?.const));
      if (values.some((v) => v === undefined) || new Set(values).size !== values.length) continue;
      if (!tagged.every((o) => requiredNames(o).includes(key))) continue;
      if (catchAll && obj(lastProps[key])?.type !== "string") return undefined;
      return { tag: key, fallback: catchAll, options: resolved };
    }
    return undefined;
  }

  #union(name: string, scope: Scope, discriminator: { tag: string; fallback: boolean; options: readonly Schema[] }, doc?: string): Decl {
    const path = scope.path === "" ? name : `${scope.path}.${name}`;
    const inner: Scope = { path, nested: [] };
    const tag = discriminator.tag;
    const tagged = discriminator.options.filter((o) => typeof obj(obj(o.properties)?.[tag])?.const === "string");
    const variants: Variant[] = tagged.map((option) => {
      const value = str(obj(obj(option.properties)![tag])!.const)!;
      const caseName = camel(value);
      if (caseName === "unknown") throw new Error(`${path}: a variant named unknown`);
      const vdoc = str(option.description);
      const docPart = vdoc ? { doc: vdoc } : {};
      const required = requiredNames(option);
      const others = Object.entries(obj(option.properties)!).filter(([k]) => k !== tag);
      if (others.length === 0) return { tag: value, case: caseName, ...docPart, payload: { k: "none" } };
      if (others.length === 1 && required.includes(others[0]![0]) && !("default" in obj(others[0]![1])!) && !nonNull(obj(others[0]![1])!)) {
        const [json, member] = others[0]!;
        const field = this.#field(json, obj(member)!, true, inner);
        const label = field.ty.t === "ref" || camel(json) === caseName ? undefined : camel(json);
        return { tag: value, case: caseName, ...docPart, payload: { k: "direct", field, ...(label ? { label } : {}) } };
      }
      const structName = this.#nestedName(pascal(value), inner, true);
      inner.nested.push(this.#struct(structName, option, inner, { json: tag, value }));
      return { tag: value, case: caseName, ...docPart, payload: { k: "struct", type: `${path}.${structName}` } };
    });
    return { k: "union", name, ...(doc ? { doc } : {}), tag, variants, fallback: discriminator.fallback, nested: inner.nested };
  }

  #untagged(name: string, schema: Schema, scope: Scope, doc?: string): Decl {
    const path = scope.path === "" ? name : `${scope.path}.${name}`;
    const inner: Scope = { path, nested: [] };
    const options: UntaggedOption[] = list(schema.anyOf ?? schema.oneOf).map((option, index) => {
      const ref = refName(option);
      if (ref !== undefined) return { case: camel(Model.swiftName(ref)), ty: this.#ty(option, inner, `Option${index + 1}`) };
      if (option.type === "string" && typeof option.const === "string") {
        return { case: camel(option.const), ty: { t: "string" }, literal: option.const };
      }
      const properties = Object.entries(obj(option.properties) ?? {});
      if (option.type === "object" && properties.length === 1 && option.additionalProperties === undefined) {
        const [json, member] = properties[0]!;
        const field = this.#field(json, obj(member)!, requiredNames(option).includes(json), inner);
        return { case: camel(json), ty: field.ty, member: field };
      }
      throw new Error(`${path}: no rule for option ${index}`);
    });
    if (new Set(options.map((o) => o.case)).size !== options.length) throw new Error(`${path}: options with the same name`);
    return { k: "untagged", name, ...(doc ? { doc } : {}), options, nested: inner.nested };
  }
}

/** The Swift spelling of a type. */
export function tyName(ty: Ty): string {
  switch (ty.t) {
    case "string":
      return "String";
    case "bool":
      return "Bool";
    case "int":
      return "Int";
    case "double":
      return "Double";
    case "timestamp":
      return "Timestamp";
    case "bytes":
      return "Data";
    case "json":
      return "JSONValue";
    case "array":
      return `[${tyName(ty.of)}]`;
    case "map":
      return `[String: ${tyName(ty.of)}]`;
    case "ref":
      return ty.name;
  }
}
