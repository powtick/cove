/** A session id: a UUIDv7 from the generator the product injects. */
export type SessionId = string;
/** A turn id, from the decoder. */
export type TurnId = string;
/** An item id, from the decoder. */
export type ItemId = string;
/** An interaction id, from the decoder. */
export type InteractionId = string;
/** An input id, chosen by the client; unique within the session. */
export type InputId = string;
/** An RFC 3339 UTC timestamp ending in `Z`, at most millisecond precision. */
export type Timestamp = string;

/** The Unix epoch as a timestamp: the time a record without one, or a session's `since`, is stamped with. */
export const EPOCH: Timestamp = "1970-01-01T00:00:00.000Z";

/** Formats caller-supplied milliseconds since the Unix epoch as a timestamp (`2026-11-30T10:00:00.123Z`). */
export function timestampFromMillis(ms: number): Timestamp {
  return new Date(ms).toISOString();
}

/** Omit a computed deadline when it is missing or outside the supported Date range. */
export function tryTimestampFromMillis(ms: number | undefined): Timestamp | undefined {
  return ms !== undefined && Math.abs(ms) < 8_640_000_000_000_000 ? timestampFromMillis(ms) : undefined;
}

/** Milliseconds since the Unix epoch for a timestamp (0 when it is absent or unreadable), for comparing and timing. */
export function millisFromTimestamp(timestamp: Timestamp | undefined): number {
  return timestamp === undefined ? 0 : Date.parse(timestamp) || 0;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether `id` is a lowercase UUIDv7 with hyphens. */
export function isUuidV7(id: string): boolean {
  return UUID_V7.test(id);
}

/**
 * A UUIDv7 from a time and 10 random bytes the caller supplies. ABP never
 * generates random values itself; products build their session id generator
 * on this (or on their platform's UUIDv7).
 */
export function uuidV7(ms: number, random: Uint8Array): string {
  const b = new Uint8Array(16);
  let t = Math.max(0, Math.floor(ms));
  for (let i = 5; i >= 0; i--) {
    b[i] = t % 256;
    t = Math.floor(t / 256);
  }
  for (let i = 0; i < 10; i++) b[6 + i] = random[i] ?? 0;
  b[6] = 0x70 | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
