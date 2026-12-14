/**
 * Agent Bridge Protocol client: the sync engine and the reducer.
 *
 * {@link ClientEngine} turns bytes from the bridge into session snapshots
 * and requests into bytes, without any I/O. The reducer is the protocol's
 * own (re-exported from `@agent-bridge/protocol`), so a client and the
 * bridge always compute the same state from the same events.
 */

export { type ApplyResult, applyEnvelope, reduceEvent, SnapshotDraft } from "@agent-bridge/protocol";
export { type ClientConfig, ClientEngine, type ClientOutput } from "./engine.js";
