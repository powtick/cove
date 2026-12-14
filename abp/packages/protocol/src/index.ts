/**
 * Agent Bridge Protocol types.
 *
 * Every wire type is a zod schema plus the TypeScript type inferred from it.
 * Parsing follows the compatibility rules: unknown fields are ignored, string
 * enums are open (each names the value unknown ones fall back to), and
 * unknown variants of tagged unions (item bodies, events, content blocks)
 * are kept verbatim. The JSON Schema in `schema/` is generated from these
 * schemas.
 */

export * from "./background.js";
export * from "./bytes.js";
export * from "./capability.js";
export * from "./cards.js";
export * from "./common.js";
export * from "./errors.js";
export * from "./event.js";
export * from "./ids.js";
export * from "./input.js";
export * from "./interaction.js";
export * from "./item.js";
export * from "./json.js";
export * from "./json-schema.js";
export * from "./methods.js";
export * from "./raw.js";
export * from "./reducer.js";
export * from "./registry.js";
export * from "./result.js";
export * from "./schema.js";
export * from "./session.js";
export * from "./turn.js";
export * from "./version.js";
