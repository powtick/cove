/** A JSON Schema node, as read from `schema/*.json`. */
export type Schema = { readonly [key: string]: unknown };

/** A value that is a JSON object, else `undefined`. */
export const obj = (value: unknown): Schema | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Schema) : undefined);
/** A value that is a JSON array, else `[]`. */
export const list = (value: unknown): Schema[] => (Array.isArray(value) ? (value as Schema[]) : []);
export const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
export const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

/** The name in a `$ref` (`Item.json` or `./Item.json` → `Item`). */
export function refName(schema: Schema): string | undefined {
  const ref = str(schema.$ref);
  return ref === undefined ? undefined : ref.replace(/^\.\//, "").replace(/\.json$/, "");
}

/** The names in `required`. */
export function requiredNames(schema: Schema): string[] {
  return (schema.required as string[] | undefined) ?? [];
}

/** A pattern constrains valid strings, so its examples are sample inputs only. */
export function isOpenEnum(schema: Schema): boolean {
  return schema.type === "string" && schema.pattern === undefined && Array.isArray(schema.examples);
}

/** An object must not match all these constants together. A nested constant is a union tag. */
export type ForbiddenField = { field: string; tag?: string; value: string | boolean };

export function forbiddenFields(schema: Schema, path: string): ForbiddenField[] {
  if (schema.not === undefined) return [];
  const rule = obj(schema.not);
  const fields = Object.entries(obj(rule?.properties) ?? {});
  if (rule?.type !== "object" || !fields.length || requiredNames(rule).some((key) => !fields.some(([name]) => name === key))) {
    throw new Error(`${path}: unsupported object not`);
  }
  return fields.map(([field, value]) => {
    const test = obj(value);
    if (requiredNames(rule).includes(field) && typeof test?.const === "boolean") return { field, value: test.const };
    const tags = Object.entries(obj(test?.properties) ?? {});
    if (requiredNames(schema).includes(field) && tags.length === 1) {
      const [tag, match] = tags[0]!;
      const literal = str(obj(match)?.const);
      if (literal !== undefined) return { field, tag, value: literal };
    }
    throw new Error(`${path}.${field}: unsupported not condition`);
  });
}

/** Restrictions on an optional open-enum member of each array element. */
export type ArrayRule = { field: string; required: boolean; excluded: string[] };

export function arrayRules(schema: Schema, path: string): ArrayRule[] {
  const rules: ArrayRule[] = [];
  function add(item: Schema | undefined, required: boolean): void {
    const fields = Object.entries(obj(item?.properties) ?? {});
    const keys = item && requiredNames(item);
    if (fields.length !== 1 || keys?.length !== 1 || fields[0]![0] !== keys[0]) throw new Error(`${path}: expected one required item field`);
    const [field, member] = fields[0]!;
    const test = obj(member);
    const excluded = required ? [obj(test?.not)?.const] : test?.enum;
    if (!Array.isArray(excluded) || !excluded.length || !excluded.every((v) => typeof v === "string")) throw new Error(`${path}.${field}: unsupported item condition`);
    rules.push({ field, required, excluded });
  }
  // not.contains forbids matches only when the field is present. allOf.items also requires its presence.
  if (schema.not !== undefined) add(obj(obj(schema.not)?.contains), false);
  for (const rule of list(schema.allOf)) add(obj(rule.items), true);
  return rules;
}
