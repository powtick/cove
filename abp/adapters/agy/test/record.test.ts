import { expect, test } from "bun:test";
import type { Run } from "../../../tools/dev/src/record/profile.js";
import { KIT } from "../../../tools/dev/src/record/profiles.js";
import record from "./record.js";

test("the separate child resume process uses the recording model and effort", async () => {
  const agent = record({ ...KIT, background: { ...KIT.background, observed: async () => {} } });
  const child = "00000000-0000-7000-8000-000000000002";
  const args: string[] = [];
  const run = {
    agent,
    options: { launch: { permissions: "allow" } },
    rec: { hooks: ["parent", child].map((conversationId) => ({ event: "SessionStart", payload: { conversationId } })) },
    launch() {},
    ready() {},
    snap() {},
    submit() {},
    waitScreenGone() {},
    probe(command: string[]) {
      args.push(...command);
      throw new Error("probe captured");
    },
  } as unknown as Run;
  const scenario = agent.scenarios!.find((s) => s.name === "subagent-resume")!;
  await expect(scenario.run(run)).rejects.toThrow("probe captured");
  expect(args).toEqual(["--conversation", child, "--model", "gemini-4-neon-low", "--print", "Reply only ARCHIVE-RESUMED."]);
});
