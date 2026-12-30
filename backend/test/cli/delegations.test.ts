import { expect, test } from "bun:test";
import { parseCliArgs, renderSkillDoc } from "../../src/cli/index.js";
import { formatCliError } from "../../src/cli/output.js";

const resolveCwd = () => "/repo";
test("explains why a group cannot be cancelled individually", () => {
  expect(formatCliError({ name: "input_not_editable" }, { json: false, isTTY: true })).toContain("whole queue");
});
test("delegation reporting validates on and off, independently of waiting", () => {
  const parse = (...args: string[]) => parseCliArgs(args, { resolveCwd, generateRequestId: () => "id" });
  expect(parse("create", "task", "--report", "off")).toMatchObject({ params: { report: false } });
  expect(parse("send", "s", "task", "--report", "on", "--wait")).toMatchObject({ call: { params: { report: true, report_wait: true } } });
  expect(parse("send", "s", "task", "--report", "off")).toMatchObject({ params: { report: false } });
  expect(parse("send", "--cancel", "s:id", "--report", "on")).toMatchObject({ kind: "error" });
  expect(parse("create", "task", "--report", "yes")).toMatchObject({ kind: "error" });
  expect(renderSkillDoc()).toContain("--report on|off");
});
