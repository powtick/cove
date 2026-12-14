import * as z from "zod";

/**
 * Converts named schemas to JSON Schema documents (draft 2020-12), one per
 * name. References between them become relative `$ref`s to `<Name>.json`.
 * Schemas describe the JSON form as accepted on the wire: optional fields
 * are not required and unknown members are allowed.
 */
export function toJsonSchemas(named: Record<string, z.ZodType>): Record<string, object> {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(named)) registry.add(schema, { id });
  const out = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
    uri: (id) => `${id}.json`,
  });
  return out.schemas as Record<string, object>;
}
