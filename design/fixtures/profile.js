// @ts-check
// Your profile in a domain (components §16): the avatar's letter and color, and the domain mark's letter
// (components §3). The desktop renderer and tests use these pure functions.

/** How many avatar colors there are (tokens `avatar-1` … `avatar-8`). */
export const AVATAR_COLORS = 8;

/**
 * @typedef {object} Profile
 * @property {string} name   what you are called in this domain (defaults to the hub machine's user name)
 * @property {string} [photo] a picture's URL; without one the avatar is the name's first letter
 */

/**
 * The first character a mark or an avatar shows: one CJK character, or a Latin letter in upper case.
 * Leading spaces and punctuation are skipped; an empty name gives "?".
 * @param {string} name
 * @returns {string}
 */
export function initialOf(name) {
  for (const ch of name.trim()) {
    if (/[\p{L}\p{N}]/u.test(ch)) return ch.toLocaleUpperCase();
  }
  return "?";
}

/**
 * Which of the avatar colors a name gets (1-based, the `avatar-N` token): its code points summed, modulo the
 * number of colors, so both ends agree and renaming may change it.
 * @param {string} name
 * @returns {number}
 */
export function avatarColor(name) {
  let sum = 0;
  for (const ch of name.trim()) sum += ch.codePointAt(0) ?? 0;
  return (sum % AVATAR_COLORS) + 1;
}

/**
 * A profile with its name cleaned up for saving: trimmed; an empty name or the same name is no change (null).
 * @param {Profile} current
 * @param {string} typed
 * @returns {Profile | null}
 */
export function renamed(current, typed) {
  const name = typed.trim();
  if (name === "" || name === current.name) return null;
  return { ...current, name };
}
