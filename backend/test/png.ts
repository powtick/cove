import { Buffer } from "node:buffer";
import { crc32, deflateSync } from "node:zlib";

function numberBytes(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}
function chunk(name: string, data: Uint8Array) {
  const body = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([numberBytes(data.length), body, numberBytes(crc32(body))]);
}
export function png({ width = 128, height = 128, type = 6, depth = 8, interlace = 0, filter = 0, photo = false, round = false, extra = 0 } = {}) {
  const channels = [1, 0, 3, 1, 2, 0, 4][type] ?? 0;
  const rows = Buffer.alloc((128 * channels + 1) * 128 + extra);
  let i = 0;
  for (let y = 0; y < 128; y++) {
    rows[i++] = filter;
    for (let x = 0; x < 128; x++) {
      const ink = round ? Math.hypot(x - 48.5, y - 62.5) < 35 : x >= 4 && x < 68 && y >= 45 && y < 95;
      const level = photo ? x + y : ink ? 0 : 255;
      const samples = type === 3 ? [ink ? 0 : 1] : type === 4 ? [0, 255 - level] : type === 6 ? [0, 0, 0, 255 - level] : [level, level, level];
      for (const s of samples.slice(0, channels)) rows[i++] = s;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([numberBytes(width), numberBytes(height), Buffer.from([depth, type, 0, 0, interlace])])),
    ...(type === 3 ? [chunk("PLTE", Buffer.from([0, 0, 0, 255, 255, 255])), chunk("tRNS", Buffer.from([255, 0]))] : []),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
