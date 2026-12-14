// `Range: bytes=…` of `GET /files/{ref}` and `GET /node/files/{ref}` (docs/architecture/api.md §5.1): one range,
// so a download that broke resumes where it stopped. Several ranges are answered with the whole file. Pure.

export type ByteRange =
  /** The whole file: no header, or one this hub does not split. */
  | { readonly kind: "all" }
  /** `206` with `Content-Range: bytes start-end/size` (`end` inclusive). */
  | { readonly kind: "part"; readonly start: number; readonly end: number }
  /** `416` with `Content-Range: bytes *\/size`. */
  | { readonly kind: "unsatisfiable" };

const ONE = /^bytes=(\d*)-(\d*)$/;

export function byteRange(header: string | null | undefined, size: number): ByteRange {
  if (header === null || header === undefined) return { kind: "all" };
  const match = ONE.exec(header.trim());
  if (match === null) return { kind: "all" };
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return { kind: "all" };
  if (from === "") {
    // The last `to` bytes.
    const suffix = Number(to);
    if (suffix === 0 || size === 0) return { kind: "unsatisfiable" };
    return { kind: "part", start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(from);
  if (start >= size) return { kind: "unsatisfiable" };
  const end = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (end < start) return { kind: "unsatisfiable" };
  return { kind: "part", start, end };
}
