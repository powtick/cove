import { expect, test } from "bun:test";
import { COVE_EXT } from "@cove/backend/ops";
import { PAGE_LIMIT } from "../src/renderer/src/data/cove";
import { readSwitches, switchStamp } from "../src/renderer/src/data/switches";
import { makeT, STRINGS } from "../src/renderer/src/shared";
import { switchFailureText } from "../src/shared/switch-failure";

const base = { id: "s", at: "2026-12-11T09:00:00Z", input_id: "prompt", target: { service: null, model: "A" }, outcome: "switched" } as const;

test("switch history takes next as after, discarding a stale response", async () => {
  const requests: unknown[] = [];
  const link = {
    request: async (method: string, params?: unknown) => {
      requests.push([method, params]);
      return requests.length === 1 ? { items: [base], next: "c" } : { items: [{ ...base, id: "earlier" }] };
    },
  };
  expect((await readSwitches(link, "session", () => true))?.map((r) => r.id)).toEqual(["s", "earlier"]);
  expect(requests).toEqual([
    ["_cove/session/switch_history", { session: "session", limit: PAGE_LIMIT }],
    ["_cove/session/switch_history", { session: "session", limit: PAGE_LIMIT, after: "c" }],
  ]);
  expect(await readSwitches(link, "session", () => false)).toBeUndefined();
});

test("a stamp belongs to its own input and cannot supply switch facts for a different one", () => {
  const ext = { [COVE_EXT]: { service_switch: base } };
  expect(switchStamp(ext, "prompt")).toEqual(base);
  expect(switchStamp(ext, "other")).toBeUndefined();
  expect(switchStamp({ [COVE_EXT]: { service_switch: { input_id: "prompt" } } }, "prompt")).toBeUndefined();
});

test("switch refusals use one cause and only mention a confirmed restoration", () => {
  const t = makeT(STRINGS.en);
  expect(switchFailureText(t, "demo", "service_removed")).toBe("Couldn’t switch to demo. The model was removed.");
  expect(switchFailureText(t, "demo", "launch_failed", "native low")).toBe("Couldn’t switch to demo. The agent couldn’t start. Reverted to native low.");
});
