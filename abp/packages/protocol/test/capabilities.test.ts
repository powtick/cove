import { describe, expect, test } from "bun:test";

import { CapabilitiesSchema, capabilityKey, capabilityParams, narrowCapabilities, parseCapabilityKey, supports, widenedCapability } from "../src/index.js";

describe("capability keys", () => {
  test("parse and format", () => {
    expect(parseCapabilityKey("session.steering@1")).toEqual({ id: "session.steering", major: 1 });
    expect(capabilityKey("session.steering", 1)).toBe("session.steering@1");
    expect(parseCapabilityKey("_vendor.thing@12")?.id.startsWith("_")).toBe(true);
    for (const bad of [
      "session.steering",
      "session.steering@0",
      "session.steering@01",
      "session.steering@+1",
      "Session.steering@1",
      "session..steering@1",
      "@1",
      "1abc@1",
      "session.steering@4294967296",
    ]) {
      expect(parseCapabilityKey(bad)).toBeUndefined();
    }
    expect(capabilityKey("Bad", 1)).toBeUndefined();
    expect(capabilityKey("ok", 0)).toBeUndefined();
  });
});

describe("capability maps", () => {
  test("wire form is a map of parameter objects", () => {
    const caps = { "session.steering@1": { max_queue: 4 }, "session.interrupt@1": {} };
    const parsed = CapabilitiesSchema.parse(JSON.parse(JSON.stringify(caps)));
    expect(parsed).toEqual(caps);
    expect(Object.keys(parsed)).toEqual(["session.interrupt@1", "session.steering@1"]);
    expect(supports(parsed, "session.steering", 1)).toBe(true);
    expect(supports(parsed, "session.steering", 2)).toBe(false);
    expect(capabilityParams(parsed, "session.steering", 1)).toEqual({ max_queue: 4 });
  });

  test("malformed entries are dropped, not fatal", () => {
    const parsed = CapabilitiesSchema.parse({
      "session.steering@1": {},
      "no-version": {},
      "session.interrupt@1": true,
      "session.list@1": [],
      "session.future@3": { x: 1 },
    });
    expect(Object.keys(parsed)).toEqual(["session.future@3", "session.steering@1"]);
  });

  test("sessions can only narrow", () => {
    const ceiling = { "session.steering@1": {}, "session.interrupt@1": {} };
    const narrower = { "session.steering@1": {} };
    const wider = { ...narrower, "terminal.attach@1": {} };
    expect(widenedCapability(narrower, ceiling)).toBeUndefined();
    expect(widenedCapability(wider, ceiling)).toBe("terminal.attach@1");
    expect(narrowCapabilities(wider, ceiling)).toEqual(narrower);
  });
});
