// What a domain's name may be, and the character and tint that stand for a domain without a logo
// (design/usecases/domain-name.json, shared with CoveKit): the hub refuses a longer name, and both clients say so while it
// is typed.
import { DOMAIN_NAME_MAX_WIDTH } from "../shared/constants.js";

/** Characters drawn two columns wide: Hangul, kana, Han and full-width forms, and emoji. */
const WIDE = /^[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{1faff}\u{20000}-\u{3fffd}]/u;

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

function split(name: string): string[] {
  return [...characters.segment(name)].map((s) => s.segment);
}

/** Whether the trimmed name fits: a wide character counts as two. */
export function domainNameFits(name: string): boolean {
  return split(name.trim()).reduce((width, c) => width + (WIDE.test(c) ? 2 : 1), 0) <= DOMAIN_NAME_MAX_WIDTH;
}

/** What stands for a domain without a logo: the first character of its name. */
export function domainLabel(name: string): string {
  return split(name.trim())[0] ?? "";
}

/** How many tints there are for domains without a logo (design/tokens/tokens.json `domain-1` and up). */
export const DOMAIN_TINTS = 6;

/**
 * Which tint, from 0, a domain has among those joined. It comes from the id, so both clients show the same one and a new
 * name keeps it; a tint another domain already has gives the next free one, in the order of the ids.
 */
export function domainTint(id: string, joined: readonly string[]): number {
  const own = (of: string) => new TextEncoder().encode(of).reduce((sum, byte) => sum + byte, 0) % DOMAIN_TINTS;
  const taken = new Set<number>();
  for (const each of [...joined].sort()) {
    if (taken.size === DOMAIN_TINTS) taken.clear();
    let tint = own(each);
    while (taken.has(tint)) tint = (tint + 1) % DOMAIN_TINTS;
    if (each === id) return tint;
    taken.add(tint);
  }
  return own(id);
}
