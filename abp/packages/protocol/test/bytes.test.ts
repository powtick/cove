import { expect, test } from "bun:test";

import { base64Decode, base64Encode, Utf8Decoder, utf8Decode, utf8DecodeStrict, utf8Encode } from "../src/index.js";

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

test("base64 known vectors", () => {
  for (const [plain, encoded] of [
    ["", ""],
    ["f", "Zg=="],
    ["fo", "Zm8="],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg=="],
    ["fooba", "Zm9vYmE="],
    ["foobar", "Zm9vYmFy"],
  ] as const) {
    expect(base64Encode(ascii(plain))).toBe(encoded);
    expect(base64Decode(encoded)).toEqual(ascii(plain));
    expect(base64Decode(encoded.replace(/=+$/, ""))).toEqual(ascii(plain));
  }
});

test("base64 rejects garbage", () => {
  for (const bad of ["Z", "Zg=", "Zg===", "Z=g=", "Zh==", "Zm9v!", "Zm 9v"]) {
    expect(base64Decode(bad)).toBeUndefined();
  }
});

test("utf8 round trips and replaces invalid bytes", () => {
  const text = "aé€😀";
  expect(utf8Decode(utf8Encode(text))).toBe(text);
  expect(utf8Encode("\ud800")).toEqual(Uint8Array.of(0xef, 0xbf, 0xbd));
  expect(utf8DecodeStrict(Uint8Array.of(0x61, 0xff))).toBeUndefined();
  expect(utf8Decode(Uint8Array.of(0x61, 0xff))).toBe("a�");
  // Overlong encodings and surrogates are invalid.
  expect(utf8Decode(Uint8Array.of(0xc0, 0xaf))).toBe("��");
  expect(utf8Decode(Uint8Array.of(0xed, 0xa0, 0x80))).toBe("���");
});

test("streaming decoder keeps split sequences", () => {
  const bytes = utf8Encode("aé€😀");
  for (let split = 0; split <= bytes.length; split++) {
    const d = new Utf8Decoder();
    const s = d.push(bytes.slice(0, split)) + d.push(bytes.slice(split)) + d.finish();
    expect(s).toBe("aé€😀");
  }
  const d = new Utf8Decoder();
  expect(d.push(Uint8Array.of(0x61, 0xff, 0x62, 0xe2, 0x82))).toBe("a�b");
  expect(d.finish()).toBe("�");
});

test("any bytes, in chunks of any size, decode as the encoding standard says", () => {
  // Sequences that are whole, cut off, overlong, surrogates, out of range and stray, in every order a small generator makes.
  const pieces = ["61", "c3a9", "e282ac", "f09f9880", "efbbbf", "c3", "e282", "f09f98", "80", "c0af", "eda080", "f4908080", "ff", "e0809f"].map((hex) =>
    Uint8Array.from(hex.match(/../g)!, (b) => Number.parseInt(b, 16)),
  );
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 400; round++) {
    const bytes = Uint8Array.from(Array.from({ length: 1 + next(12) }, () => [...pieces[next(pieces.length)]!]).flat());
    const expected = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    expect(utf8Decode(bytes)).toBe(expected);
    const size = 1 + next(5);
    const decoder = new Utf8Decoder();
    let text = "";
    for (let i = 0; i < bytes.length; i += size) text += decoder.push(bytes.subarray(i, i + size));
    expect(text + decoder.finish()).toBe(expected);
    const valid = !expected.includes("\ufffd");
    expect(utf8DecodeStrict(bytes)).toBe(valid ? expected : undefined);
    expect(decoder.errors > 0).toBe(!valid);
  }
});
