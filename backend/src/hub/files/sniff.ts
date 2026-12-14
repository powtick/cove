// What an uploaded file is, by its first bytes (docs/architecture/tables.md `files`: "mime: verified by the hub against the file header";
// `kind` decides nothing about how it is sent, the client picks `image` or `attachment` per message). Only raster
// formats agents read count as images; a claim of `image/*` the bytes do not back up is not believed. Pure.

/** Bytes to read from the start of a file to tell what it is. */
export const SNIFF_BYTES = 32;

export interface Sniffed {
  readonly mime: string;
  readonly kind: "image" | "file";
}

const GENERIC = "application/octet-stream";

function startsWith(head: Uint8Array, bytes: readonly number[], at = 0): boolean {
  return bytes.every((b, i) => head[at + i] === b);
}

function ascii(head: Uint8Array, text: string, at = 0): boolean {
  return startsWith(
    head,
    [...text].map((c) => c.charCodeAt(0)),
    at,
  );
}

function imageMime(head: Uint8Array): string | undefined {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(head, "GIF87a") || ascii(head, "GIF89a")) return "image/gif";
  if (ascii(head, "RIFF") && ascii(head, "WEBP", 8)) return "image/webp";
  if (ascii(head, "ftyp", 4)) {
    if (["heic", "heix", "heim", "heis"].some((brand) => ascii(head, brand, 8))) return "image/heic";
    if (["mif1", "msf1"].some((brand) => ascii(head, brand, 8))) return "image/heif";
    if (["avif", "avis"].some((brand) => ascii(head, brand, 8))) return "image/avif";
  }
  return undefined;
}

/** What `head` (the first `SNIFF_BYTES` or fewer) is; `declared` is what the client said. */
export function sniff(head: Uint8Array, declared: string): Sniffed {
  const image = imageMime(head);
  if (image !== undefined) return { mime: image, kind: "image" };
  if (ascii(head, "%PDF-")) return { mime: "application/pdf", kind: "file" };
  const claimed = declared.trim().toLowerCase();
  if (claimed === "" || claimed.startsWith("image/") || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(claimed)) return { mime: GENERIC, kind: "file" };
  return { mime: claimed, kind: "file" };
}
