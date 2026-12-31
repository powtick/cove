import { expect, test } from "bun:test";
import type { JsonObject } from "@agent-bridge/protocol";
import { parseCliArgs, renderCommandHelp } from "../../src/cli/index.js";
import { PROVIDER_FLOW } from "../../src/ops/cli-commands.js";

const registrationCases: { args: string[]; op: string; params: JsonObject }[] = [
  { args: ["provider", "rm", "provider-id"], op: "provider/remove", params: { provider: "provider-id" } },
  {
    args: ["provider", "ls", "--agent", "claude", "--limit", "2", "--after", "cursor"],
    op: "provider/list",
    params: { agent: "claude-code", limit: 2, after: "cursor" },
  },
  {
    args: ["provider", "edit", "provider-id", "--version", "3", "--name", "Renamed"],
    op: "provider/update",
    params: { provider: "provider-id", version: 3, name: "Renamed" },
  },
  {
    args: [
      "model",
      "add",
      "--provider",
      "provider-id",
      "--name",
      "org/model",
      "--context-window",
      "200000",
      "--efforts",
      "low,max",
      "--default-effort",
      "max",
      "--image-input",
      "true",
      "--other",
      'model_verbosity = "low"',
    ],
    op: "model/create",
    params: {
      provider: "provider-id",
      name: "org/model",
      context_window: 200000,
      efforts: ["low", "max"],
      default_effort: "max",
      image_input: true,
      other: 'model_verbosity = "low"',
      request_id: "register",
    },
  },
  {
    args: ["model", "edit", "model-id", "--version", "2", "--efforts", "", "--default-effort", "", "--image-input", "false", "--other", ""],
    op: "model/update",
    params: { model: "model-id", version: 2, efforts: [], default_effort: null, image_input: false, other: "" },
  },
];
test.each(registrationCases)("parses registration flags for $op", ({ args, op, params }) => {
  expect(parseCliArgs(args, { resolveCwd: () => "/repo", generateRequestId: () => "register" })).toEqual({ kind: "call", op, params, meta: { json: false } });
});

test("help on adding a provider keeps the examples including their shell heredoc delimiters", () => {
  const script = PROVIDER_FLOW.join("\n");
  expect(renderCommandHelp(["provider"])).toContain(script);
  expect(renderCommandHelp(["provider", "add"])).toContain(script);
  expect(renderCommandHelp(["provider", "ls"])).not.toContain(script);
});
