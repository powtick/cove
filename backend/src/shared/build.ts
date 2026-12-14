// Release builders embed these two values with bun build --define. A source checkout has no signing authority.
declare const COVE_BUILD_VERSION: string;
declare const COVE_RELEASE_SPKI: string;
export const BUILD_VERSION = typeof COVE_BUILD_VERSION === "undefined" ? "0.0.0" : COVE_BUILD_VERSION;
export const RELEASE_SPKI = typeof COVE_RELEASE_SPKI === "undefined" ? undefined : COVE_RELEASE_SPKI || undefined;
export const RELEASE_PUBLIC_KEY = RELEASE_SPKI && `-----BEGIN PUBLIC KEY-----\n${RELEASE_SPKI}\n-----END PUBLIC KEY-----\n`;
