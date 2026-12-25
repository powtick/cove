// What a domain's name may be and its two-character label (design/usecases/domain-name.json, shared with CoveKit):
// the hub refuses a longer one, and both clients say so while it is typed.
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

/** What stands for a domain without a logo: the first two characters of its name, spaces left out. */
export function domainLabel(name: string): string {
  return split(name.replace(/\s+/gu, "")).slice(0, 2).join("");
}
