// What an upload is by its first bytes, and how a `Range` header is read.
import { describe, expect, test } from "bun:test";

import { byteRange } from "../../../src/hub/files/range.js";
import { sniff } from "../../../src/hub/files/sniff.js";

const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

describe("sniff", () => {
  test("raster images by their magic bytes, whatever the client said", () => {
    expect(sniff(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "application/octet-stream")).toEqual({ mime: "image/png", kind: "image" });
    expect(sniff(bytes([0xff, 0xd8, 0xff, 0xe0]), "")).toEqual({ mime: "image/jpeg", kind: "image" });
    expect(sniff(bytes("GIF89a"), "text/plain")).toEqual({ mime: "image/gif", kind: "image" });
    expect(sniff(bytes("RIFF", [0, 0, 0, 0], "WEBP"), "image/png")).toEqual({ mime: "image/webp", kind: "image" });
    expect(sniff(bytes([0, 0, 0, 0x18], "ftypheic"), "")).toEqual({ mime: "image/heic", kind: "image" });
    expect(sniff(bytes([0, 0, 0, 0x18], "ftypmif1"), "")).toEqual({ mime: "image/heif", kind: "image" });
    expect(sniff(bytes([0, 0, 0, 0x18], "ftypavif"), "")).toEqual({ mime: "image/avif", kind: "image" });
  });

  test("a claimed image the bytes do not back up is a plain file", () => {
    expect(sniff(bytes("<svg xmlns="), "image/svg+xml")).toEqual({ mime: "application/octet-stream", kind: "file" });
    expect(sniff(bytes("hello"), "image/png")).toEqual({ mime: "application/octet-stream", kind: "file" });
  });

  test("other files keep a well-formed declared type", () => {
    expect(sniff(bytes("%PDF-1.7"), "text/plain")).toEqual({ mime: "application/pdf", kind: "file" });
    expect(sniff(bytes("a,b\n1,2"), " Text/CSV ")).toEqual({ mime: "text/csv", kind: "file" });
    expect(sniff(bytes("x"), "not a type")).toEqual({ mime: "application/octet-stream", kind: "file" });
    expect(sniff(new Uint8Array(0), "")).toEqual({ mime: "application/octet-stream", kind: "file" });
  });
});

describe("byteRange", () => {
  test("no header, or one this hub does not split, is the whole file", () => {
    expect(byteRange(undefined, 10)).toEqual({ kind: "all" });
    expect(byteRange(null, 10)).toEqual({ kind: "all" });
    expect(byteRange("bytes=0-1,4-5", 10)).toEqual({ kind: "all" });
    expect(byteRange("items=0-1", 10)).toEqual({ kind: "all" });
    expect(byteRange("bytes=-", 10)).toEqual({ kind: "all" });
  });

  test("one range, open-ended or from the end, clipped to the size", () => {
    expect(byteRange("bytes=4-", 10)).toEqual({ kind: "part", start: 4, end: 9 });
    expect(byteRange("bytes=2-5", 10)).toEqual({ kind: "part", start: 2, end: 5 });
    expect(byteRange("bytes=2-99", 10)).toEqual({ kind: "part", start: 2, end: 9 });
    expect(byteRange("bytes=-3", 10)).toEqual({ kind: "part", start: 7, end: 9 });
    expect(byteRange("bytes=-30", 10)).toEqual({ kind: "part", start: 0, end: 9 });
  });

  test("past the end is unsatisfiable", () => {
    expect(byteRange("bytes=10-", 10)).toEqual({ kind: "unsatisfiable" });
    expect(byteRange("bytes=5-2", 10)).toEqual({ kind: "unsatisfiable" });
    expect(byteRange("bytes=-0", 10)).toEqual({ kind: "unsatisfiable" });
    expect(byteRange("bytes=-5", 0)).toEqual({ kind: "unsatisfiable" });
  });
});
