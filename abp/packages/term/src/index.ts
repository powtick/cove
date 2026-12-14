/**
 * Pure terminal computations for the Agent Bridge Protocol.
 *
 * - OSC 7501 (Program Status Protocol): parse and encode reports, scan a
 *   byte stream for them, and produce the probe query and reply.
 * - Logical keys and their encoding for the terminal's current modes;
 *   pasted text, bracketed when the program asked for it.
 * - The screen snapshot format used by fixtures and screen parsers.
 * - The interface a VT parser implements, and a tracker for the modes that
 *   affect key encoding.
 *
 * Nothing here opens a PTY, spawns a process or touches the network. The SDK
 * ships no VT emulator: products plug one in behind {@link VtParser}, or feed
 * the screen snapshots their own terminal already produces.
 */

export * from "./keys.js";
export * from "./osc7501.js";
export * from "./screen.js";
export * from "./vt.js";

import { ScreenSnapshotSchema } from "./screen.js";

/** Schemas by name; `bun run schema` writes one JSON Schema file per entry. */
export const TERM_SCHEMAS = { ScreenSnapshot: ScreenSnapshotSchema } as const;
