/**
 * Protocol version.
 *
 * Released protocol versions are dates (`YYYY-MM-DD`); each one pins a fixed
 * set of capability versions. Before the first release the only version is
 * `draft`.
 */
export type ProtocolVersion = string;

/** The unreleased working draft. */
export const DRAFT_VERSION = "draft";

/** The protocol version this package implements. */
export const PROTOCOL_VERSION: ProtocolVersion = DRAFT_VERSION;

/** Whether `version` is the working draft. */
export function isDraftVersion(version: ProtocolVersion): boolean {
  return version === DRAFT_VERSION;
}

/** Whether `version` looks like a released version (`YYYY-MM-DD`). */
export function isReleaseVersion(version: ProtocolVersion): boolean {
  return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(version);
}
