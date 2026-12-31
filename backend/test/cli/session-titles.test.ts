import { expect, test } from "bun:test";
import { parseCliArgs, renderCommandHelp, renderHelpText, renderSkillDoc } from "../../src/cli/index.js";

const parse = (args: string[]) => parseCliArgs(args, { resolveCwd: () => "/project", generateRequestId: () => "generated" });
const title = `Review\n${"a".repeat(81)}`;

test("create keeps the trimmed title separate from the address and first prompt", () => {
  expect(parse(["create", "First task", "--name", "reviewer", "--title", ` \t${title} \n`])).toMatchObject({
    kind: "call",
    op: "session/create",
    params: { name: "reviewer", title, first_input: { parts: [{ type: "text", text: "First task" }] } },
  });
});

test.each(["-review", "--review", "--json", "--node-dir", "--wait", "--"])("create treats %s as title text", (value) => {
  expect(parse(["create", "--title", value])).toEqual({
    kind: "call",
    op: "session/create",
    params: { request_id: "generated", place: { cwd: "/project", implicit_cwd: true }, title: value },
    meta: { json: false },
  });
});

test("create rejects a missing or blank title locally", () => {
  for (const args of [["--title"], ["--title="], ["--title", ""], ["--title", " \n\t "]]) {
    expect(parse(["create", ...args])).toMatchObject({ kind: "error", exitCode: 2 });
  }
});

test("rename trims the title, preserves newlines and long text and uses the supplied request ID", () => {
  expect(parse(["rename", "reviewer", `  ${title}  `, "--request-id", "rename-1"])).toEqual({
    kind: "call",
    op: "session/set_meta",
    params: { session: "reviewer", title, idempotency_key: "rename-1" },
    meta: { json: false },
  });
  expect(parse(["rename", "reviewer", "--", "--json"])).toMatchObject({ params: { title: "--json" }, meta: { json: false } });
});

test("rename rejects a missing session or title and a blank title locally", () => {
  for (const args of [[], ["peer"], ["peer", "--clear"]]) {
    expect(parse(["rename", ...args])).toMatchObject({ kind: "error", exitCode: 2 });
  }
  for (const blank of ["", " \n\t "]) {
    expect(parse(["rename", "peer", blank])).toMatchObject({ kind: "error", exitCode: 2, message: expect.stringMatching(/^session\/set_meta: .*cannot be blank/) });
  }
});

test("help and the installed skill distinguish the title from the address", () => {
  for (const doc of [renderHelpText(), renderSkillDoc()]) expect(doc).toContain("[--name name] [--title title]");
  const rename = renderCommandHelp(["rename"]);
  expect(rename).toContain("cove rename <session> <title> [--request-id <id>]");
  expect(rename).toContain("capability_missing");
  for (const doc of [rename, renderSkillDoc()]) expect(doc).toContain("The session ID and --name stay the same.");
});
