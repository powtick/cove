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
