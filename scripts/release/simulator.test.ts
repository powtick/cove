import { expect, test } from "bun:test";
import { selectPhone } from "./simulator.js";

const types = [
  { identifier: "new", productFamily: "iPhone", modelIdentifier: "iPhone10,1", minRuntimeVersion: 26 },
  { identifier: "old", productFamily: "iPhone", modelIdentifier: "iPhone9,2", minRuntimeVersion: 26 },
  { identifier: "pad", productFamily: "iPad", modelIdentifier: "iPad9,1", minRuntimeVersion: 27 },
];

function phone(udid: string, deviceTypeIdentifier: string, state = "Shutdown") {
  return { name: `Device ${udid}`, udid, deviceTypeIdentifier, isAvailable: true, state };
}

function inventory(state = "Shutdown") {
  return {
    devicetypes: types,
    runtimes: ["26.2", "26.10", "27.0"].map((version) => ({ version, identifier: version, platform: "iOS", isAvailable: version !== "27.0" })),
    devices: {
      "26.2": [phone("A", "new")],
      "26.10": [phone("B", "old", state), phone("C", "new"), phone("D", "pad"), { ...phone("E", "new"), isAvailable: false }],
      "27.0": [phone("F", "new")],
    },
  };
}

test("pick the newest available iPhone and resolve explicit names or UDIDs", () => {
  expect(selectPhone(inventory(), "26.0").udid).toBe("C");
  expect(selectPhone(inventory(), "26.0", "Device A").udid).toBe("A");
  expect(selectPhone(inventory(), "26.0", "B").name).toBe("Device B");
  for (const unsupported of ["D", "E", "F", "missing"]) expect(() => selectPhone(inventory(), "26.0", unsupported)).toThrow("No matching iPhone");
  expect(() => selectPhone(inventory(), "27.0")).toThrow("iOS 27.0+");
  expect(() => selectPhone(inventory(), "26.0", "missing")).toThrow("Xcode → Device Hub");
});

test("reuse an active iPhone and never start a second simulator or interrupt someone else's boot", () => {
  expect(selectPhone(inventory("Booted"), "26.0").udid).toBe("B");
  expect(() => selectPhone(inventory("Booted"), "26.0", "C")).toThrow("Device B is Booted");
  expect(() => selectPhone(inventory("Booting"), "26.0")).toThrow("Device B is Booting");
});
