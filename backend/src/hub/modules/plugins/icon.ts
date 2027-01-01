// The file is untrusted. Bound both input and output before touching the deflate stream.
import { Buffer } from "node:buffer";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { PLUGIN_ICON_MAX_BYTES } from "../../../shared/constants.js";

const signature = Buffer.from("89504e470d0a1a0a", "hex");
const channels = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);
function check(valid: unknown, reason: string): asserts valid {
  if (!valid) throw new Error("PNG " + reason);
}
function chunks(file: Buffer) {
  const data: Buffer[] = [];
  let palette: Buffer | undefined, alpha: Buffer | undefined;
  let end = false;
  for (let i = 33; i < file.length; ) {
    check(!end && i + 12 <= file.length, "has a truncated or trailing chunk");
    const size = file.readUInt32BE(i);
    const name = file.toString("latin1", i + 4, i + 8);
    const to = i + 8 + size;
    check(to + 4 <= file.length && file.readUInt32BE(to) === crc32(file.subarray(i + 4, to)), "chunk failed CRC");
    const bytes = file.subarray(i + 8, to);
    if (name === "IDAT") data.push(bytes);
    else if (name === "PLTE") {
      check(size > 0 && size <= 768 && size % 3 === 0, "has a broken palette");
      palette = bytes;
    } else if (name === "tRNS") alpha = bytes;
    else if (name === "IEND") end = size === 0;
    else check(/^[a-z]/.test(name), "has an unsupported chunk " + name);
    i = to + 4;
  }
  check(end && data.length, "is incomplete");
  return { data: Buffer.concat(data), alpha, palette };
}
function predictor(filter: number, left: number, up: number, corner: number) {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4: {
      const a = Math.abs(up - corner),
        b = Math.abs(left - corner),
        c = Math.abs(left + up - 2 * corner);
      if (a <= b && a <= c) return left;
      return b <= c ? up : corner;
    }
    default:
      throw new Error("PNG scanline filter is invalid");
  }
}
function scanlines(data: Buffer, n: number, stride: number) {
  const width = n * stride;
  const length = (width + 1) * n;
  let bytes: Buffer;
  try {
    bytes = inflateSync(data, { maxOutputLength: length });
  } catch {
    throw new Error("PNG pixel stream is corrupt or exceeds the declared dimensions");
  }
  check(bytes.length === length, "has missing pixels");
  const out = Buffer.alloc(width * n);
  let pos = 0;
  for (let y = 0; y < n; y++) {
    const kind = bytes[pos++] ?? -1;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      out[i] = (bytes[pos++] ?? 0) + predictor(kind, x < stride ? 0 : (out[i - stride] ?? 0), out[i - width] ?? 0, x < stride ? 0 : (out[i - width - stride] ?? 0));
    }
  }
  return out;
}
function decode(file: Buffer) {
  check(file.length <= PLUGIN_ICON_MAX_BYTES, "exceeds 128 KB");
  check(file.length >= 33 && file.subarray(0, 8).equals(signature) && file.readUInt32BE(8) === 13 && file.toString("ascii", 12, 16) === "IHDR", "header is missing");
  check(crc32(file.subarray(12, 29)) === file.readUInt32BE(29), "header failed CRC");
  const n = file.readUInt32BE(16);
  check(n === file.readUInt32BE(20) && n >= 128 && n <= 1024, "must be square, 128 to 1024 pixels");
  const kind = file.readUInt8(25);
  const stride = channels.get(kind);
  check(stride && file[24] === 8 && file[26] === 0 && file[27] === 0 && file[28] === 0, "must be non-interlaced, 8-bit grayscale, RGB, indexed, gray-alpha or RGBA");
  const { data, alpha, palette } = chunks(file);
  const pixels = scanlines(data, n, stride);
  const rgba = Buffer.alloc(n * n * 4);
  for (let i = 0, j = 0; i < pixels.length; i += stride, j += 4) {
    const value = pixels.readUInt8(i);
    if (kind === 3) {
      check(palette && value * 3 + 3 <= palette.length, "palette index is out of range");
      rgba.writeUIntBE(palette.readUIntBE(value * 3, 3), j, 3);
      rgba[j + 3] = alpha?.[value] ?? 255;
    } else {
      const gray = kind === 0 || kind === 4;
      rgba.writeUIntBE(gray ? value * 0x010101 : pixels.readUIntBE(i, 3), j, 3);
      rgba[j + 3] = kind === 4 || kind === 6 ? pixels.readUInt8(i + stride - 1) : opaque(pixels, i, stride, alpha);
    }
  }
  return { n, rgba };
}
function opaque(p: Buffer, i: number, count: number, alpha?: Buffer) {
  if (!alpha) return 255;
  check(alpha.length === count * 2, "transparency is invalid");
  for (let c = 0; c < count; c++) if (p[i + c] !== alpha.readUInt16BE(c * 2)) return 255;
  return 0;
}
function chunk(name: string, content: Buffer) {
  const b = Buffer.alloc(12 + content.length);
  b.writeUInt32BE(content.length);
  b.write(name, 4);
  b.set(content, 8);
  b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
  return b;
}
function encode(side: number, rows: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
function distance(a: number, b: number) {
  return Math.max(...[0, 8, 16].map((bit) => Math.abs(((a >> bit) & 255) - ((b >> bit) & 255))));
}
function measure(n: number, pixels: Buffer, transparent: boolean) {
  const ground = pixels.readUIntBE(0, 3);
  let left = n,
    top = n,
    right = -1,
    bottom = -1,
    area = 0,
    border = 0;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const blank = transparent ? pixels.readUInt8(i + 3) <= 16 : distance(ground, pixels.readUIntBE(i, 3)) < 14;
      if (blank) continue;
      if (!x || !y || x === n - 1 || y === n - 1) border++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      area++;
    }
  if (!area || (!transparent && border > n / 4)) return undefined;
  const w = right - left + 1,
    h = bottom - top + 1;
  const round = Math.min(w, h) / Math.max(w, h) > 0.9 && area / (w * h) > 0.61 && area / (w * h) < 0.84;
  const side = Math.ceil(Math.max(w, h) / (round ? 0.7 : 0.64));
  return { ground, side, left, top, w, h };
}
/** Recenter the artwork on opaque RGB without filtering or resampling any pixel. */
export function normalizeIcon(bytes: Uint8Array, background = "#ffffff") {
  const file = Buffer.from(bytes);
  const { n, rgba } = decode(file);
  const transparent = rgba.some((a, i) => i % 4 === 3 && a !== 255);
  const box = measure(n, rgba, transparent);
  if (!box && !transparent) return file;
  check(box, "has no visible pixels");
  const { side, left, top, w, h } = box;
  const color = transparent ? Number.parseInt(background.slice(1), 16) : box.ground;
  const pitch = 1 + side * 3;
  const rows = Buffer.alloc(pitch * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) rows.writeUIntBE(color, pitch * y + 1 + 3 * x, 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = ((y + top) * n + x + left) * 4;
      const j = pitch * (y + Math.floor((side - h) / 2)) + 1 + (x + Math.floor((side - w) / 2)) * 3;
      const a = rgba.readUInt8(i + 3) / 255;
      for (let c = 0; c < 3; c++) rows[j + c] = Math.round(rgba.readUInt8(i + c) * a + rows.readUInt8(j + c) * (1 - a));
    }
  return encode(side, rows);
}
