import * as z from "zod";

import { base64Decode, base64Encode } from "./bytes.js";

/**
 * A string enum that accepts values it does not know. Known values give
 * editor completion; any other string is kept as is.
 */
export type OpenEnum<Known extends string> = Known | (string & {});

const OPEN_ENUM_NOTE = "Open enum: unknown values must be accepted and kept. Values starting with `_` are reserved for extensions.";

/**
 * Schema of an open string enum. Any string parses; `known` lists the values
 * this version defines and shows up as `examples` in the JSON Schema.
 * `fallback` is the known value a receiver treats an unknown one as; it is
 * written into the description (read values with {@link enumOr}).
 */
export function openEnum<const Known extends readonly string[]>(known: Known, description: string, fallback?: Known[number]): z.ZodType<OpenEnum<Known[number]>> {
  const note = fallback === undefined ? OPEN_ENUM_NOTE : `${OPEN_ENUM_NOTE} Unknown values are treated as \`${fallback}\`.`;
  return z.string().meta({ description: `${description} ${note}`, examples: [...known] }) as unknown as z.ZodType<OpenEnum<Known[number]>>;
}

/** A value of an open enum as one this version knows: itself when known, `fallback` otherwise. */
export function enumOr<const Known extends readonly string[]>(value: string | undefined, known: Known, fallback: Known[number]): Known[number] {
  return value !== undefined && (known as readonly string[]).includes(value) ? (value as Known[number]) : fallback;
}

/** Whether an open-enum value or capability id is an extension (starts with `_`). */
export function isExtension(value: string): boolean {
  return value.startsWith("_");
}

/**
 * Bytes. A `Uint8Array` in TypeScript; standard base64 with padding in the
 * JSON form (fixtures, schema).
 */
export const BytesSchema = z.codec(z.base64().meta({ description: "Bytes, standard base64 with padding." }), z.instanceof(Uint8Array) as z.ZodType<Uint8Array, Uint8Array>, {
  decode: (text) => base64Decode(text) ?? new Uint8Array(),
  encode: (bytes) => base64Encode(bytes),
});

/** Non-negative safe integer, used for sequence numbers and offsets. */
export const SeqSchema = z.int().nonnegative();

/** Milliseconds, as supplied by the caller's clock. */
export const MillisSchema = z.number().nonnegative();

/** Positive integer, used for counts and sizes. */
export const PositiveSchema = z.int().positive();

/** An integer that starts at 1: a revision, an epoch, or an expected revision. */
export const CounterSchema = z.int().min(1);

/** A terminal dimension (columns, rows) or a frame channel: 1 to 65535. */
export const UInt16Schema = z.int().min(1).max(0xffff);
