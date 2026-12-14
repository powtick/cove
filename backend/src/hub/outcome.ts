// What a hub entry point answers: a value, or an error by name with the fields that error carries
// (`ops/errors.ts`). Bad input and refusals come back as values; only bugs and lost connections throw.
import type { JsonObject } from "@agent-bridge/protocol";

import type { ErrorName } from "../ops/index.js";

export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ErrorName; readonly data?: JsonObject };

export function ok<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

export function refuse(error: ErrorName, data?: JsonObject): { readonly ok: false; readonly error: ErrorName; readonly data?: JsonObject } {
  return data === undefined ? { ok: false, error } : { ok: false, error, data };
}

/** Thrown inside a transaction to roll it back and answer with a refusal; `refusal()` catches it. */
export class Refused extends Error {
  readonly error: ErrorName;
  readonly data: JsonObject | undefined;

  constructor(error: ErrorName, data?: JsonObject) {
    super(error);
    this.error = error;
    this.data = data;
  }
}

/** Runs `work`; a `Refused` thrown inside becomes the refusal it carries. */
export async function refusal<T>(work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refused) return refuse(error.error, error.data);
    throw error;
  }
}
