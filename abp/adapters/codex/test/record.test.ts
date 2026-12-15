import { expect, test } from "bun:test";
import type { RecordKit, Run } from "../../../tools/dev/src/record/profile.js";
import { backgroundScenarios } from "./background-record.js";

test("the /ps footer alone cannot open the recorded command list or confirm the slash was cleared", async () => {
  const scripts = backgroundScenarios({
    capture: (name: string, _description: string, step: unknown) => ({ name, run: step }),
    terminate: () => ({}),
    nested: () => ({}),
    pipe: () => () => {},
    prompt() {},
    observed() {},
  } as unknown as RecordKit["background"]);
  const hint = "  1 background terminal running · /ps to view · /stop to close";
  const open = hint + "\n› /   \n  /model  choose a model";
  const actions: string[] = [];
  const run = {
    type: (s: string) => actions.push(s),
    ready() {},
    quiet() {},
    waitScreen(re: RegExp) {
      if (actions.includes("/ps")) {
        expect(re.test("Background terminals")).toBe(true);
        return;
      }
      expect(re.test(hint)).toBe(false);
      expect(re.test(open)).toBe(true);
      actions.push("open");
    },
    snap: (s: string) => actions.push(s),
    keys: (s: string) => actions.push(s),
    waitScreenGone(re: RegExp) {
      expect(re.test(open)).toBe(true);
      expect(re.test(hint + "\n› Ask Codex to do anything")).toBe(false);
      actions.push("closed");
    },
    slash: (s: string) => actions.push(s),
    screen: () => "Background terminals",
  } as unknown as Run;
  await scripts.find((s) => s.name === "commands-list")!.run(run);
  expect(actions).toEqual(["/", "open", "commands", "escape", "ctrl+u", "closed", "/ps", "ps"]);
});
