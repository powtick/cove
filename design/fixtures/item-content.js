// ABP pages use byte offsets and never split a UTF-8 scalar. A client-side limit is local
// to this read, so a partial result must not trigger another bridge read.
/** @typedef {{ text: string, bytes: number, truncated?: string | undefined }} Bounded */
/** @typedef {(field: string, offset: number, length: number) => Promise<{offset: number, text: string, total_bytes: number, eof: boolean}>} ReadPage */

/** @param {string} field @param {number} bytes @param {ReadPage} read @param {number} maxBytes @returns {Promise<Bounded>} */
export async function readToolField(field, bytes, read, maxBytes) {
  const chunks = [];
  const encoder = new TextEncoder();
  let offset = 0;
  for (;;) {
    const length = Math.min(256 * 1024, maxBytes - offset);
    const page = await read(field, offset, length);
    const size = encoder.encode(page.text).length;
    const next = offset + size;
    // The remaining 1–3 bytes may not fit the next scalar.
    const boundary = size === 0 && length < 4 && bytes > maxBytes;
    if (page.offset !== offset || page.total_bytes !== bytes || size > length || next > bytes || page.eof !== (next === bytes) || (!size && !page.eof && !boundary)) {
      throw new Error("Invalid item/content page");
    }
    chunks.push(page.text);
    if (page.eof || next === maxBytes || boundary) return { text: chunks.join(""), bytes, ...(!page.eof && { truncated: "limit" }) };
    offset = next;
  }
}
