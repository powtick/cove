/**
 * The wire schemas by name, from which `bun run schema` writes `schema/`.
 * They are collected, not listed: every schema a module exports as
 * `<Name>Schema` is `<Name>`, except the scalar building blocks that stay
 * inline in the types using them. Parameters and results of methods, and
 * parameters of notifications, that no module exports are named after their
 * method (`session/close` gives `SessionCloseParams`).
 */
import * as z from "zod";

import * as background from "./background.js";
import * as capability from "./capability.js";
import * as cards from "./cards.js";
import * as common from "./common.js";
import * as errors from "./errors.js";
import * as event from "./event.js";
import * as input from "./input.js";
import * as interaction from "./interaction.js";
import * as item from "./item.js";
import * as json from "./json.js";
import * as methods from "./methods.js";
import * as raw from "./raw.js";
import * as schema from "./schema.js";
import * as session from "./session.js";
import * as turn from "./turn.js";

const MODULES: readonly Record<string, unknown>[] = [background, capability, cards, common, errors, event, input, interaction, item, json, methods, raw, schema, session, turn];

/** Exported schemas kept inline: numbers with bounds, bytes and timestamps. */
const INLINE = new Set(["Bytes", "Counter", "Millis", "Positive", "Seq", "Timestamp", "UInt16"]);

/** `session/set_meta` → `SessionSetMeta`. */
function pascal(method: string): string {
  return method
    .split(/[/_]/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

function collect(): Readonly<Record<string, z.ZodType>> {
  const out: Record<string, z.ZodType> = {};
  const named = new Set<z.ZodType>();
  const add = (name: string, value: z.ZodType) => {
    if (named.has(value) || Object.hasOwn(out, name)) return;
    out[name] = value;
    named.add(value);
  };
  for (const module of MODULES) {
    for (const [key, value] of Object.entries(module)) {
      const name = key.endsWith("Schema") ? key.slice(0, -"Schema".length) : undefined;
      if (name && !INLINE.has(name) && value instanceof z.ZodType) add(name, value);
    }
  }
  for (const method of methods.COMMAND_METHODS) {
    add(`${pascal(method)}Params`, methods.METHODS[method].params);
    add(`${pascal(method)}Result`, methods.METHODS[method].result);
  }
  for (const [method, params] of Object.entries(methods.NOTIFICATIONS)) add(`${pascal(method)}Params`, params);
  return out;
}

/** Wire schemas by name; `bun run schema` writes one JSON Schema file per entry. */
export const PROTOCOL_SCHEMAS = collect();
