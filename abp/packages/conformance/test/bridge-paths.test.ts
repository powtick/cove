/**
 * Bridge paths on Windows: watched directories, slash commands and history
 * imports join names with the native separator and recognize files by the
 * path the product reports.
 */
import { expect, test } from "bun:test";
import { defineAgent, joinPath, pathWithin, type TranscriptSource } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { utf8Encode } from "@agent-bridge/protocol";

import { World } from "../src/index.js";

const terminal = echo.forms.terminal!;
const line = (text: string) => utf8Encode(`${JSON.stringify({ type: "agent", id: text, text })}\n`);

function withTranscript(transcript: TranscriptSource) {
  return defineAgent({ ...echo, forms: { terminal: { ...terminal, sources: { ...terminal.sources, transcript } } } });
}

test("watched Windows directories join native paths and follow files under the reported path", async () => {
  const root = "C:\\Users\\Me\\.echo\\sessions";
  let later: string | undefined;
  const agent = withTranscript({
    roots: () => [root],
    accepts: (path) => path.endsWith(".jsonl") && pathWithin(path, [root]),
    watch: (main) => [joinPath(main.replace(/\.jsonl$/, ""), "subagents"), ...(later === undefined ? [] : [later])],
  });
  const world = new World({ adapters: [agent] });
  const id = "00000000-0000-7000-8000-000000000102";
  const main = `${root}\\n-2.jsonl`;
  const subagents = `${root}\\n-2\\subagents`;
  world.files.set(`${subagents}\\before.jsonl`, line("before"));
  await world.open({ id, agent: "echo", agent_version: "1.0.0", native_id: "n-2", terminal: { writable: true, cols: 80, rows: 24 } });
  await world.hook("echo", { event: "SessionStart", session_id: "n-2", transcript_path: main }, id);
  world.files.set(`${subagents}\\a1.jsonl`, line("one"));
  await world.hook("echo", { event: "UserPromptSubmit", session_id: "n-2", prompt: "go" }, id);
  await world.append(`${subagents}\\a1.jsonl`, { type: "agent", id: "two", text: "two" });
  later = `${root}\\next-day`;
  world.files.set(`${later}\\seg-2.jsonl`, line("segment"));
  await world.hook("echo", { event: "Stop", session_id: "n-2" }, id);
  const records = (await world.store.readRaw(id)).filter((r) => r.channel === "transcript" && r.label === "watch");
  expect(records.map((r) => [r.file?.path, r.file?.offset])).toEqual([
    [`${subagents}\\a1.jsonl`, 0],
    [`${subagents}\\a1.jsonl`, line("one").length],
    [`${later}\\seg-2.jsonl`, 0],
  ]);
  expect(
    world.bridge.engine
      .handle({ type: "file_changed", path: `${subagents}\\a1.jsonl`, now_ms: world.now })
      .filter((o) => o.type === "list_dir")
      .map((o) => o.path),
  ).toEqual([subagents, later]);
});

test("Windows command directories read command files under their native path", async () => {
  const commands = terminal.commands!;
  const dir = "C:\\Users\\Me\\.echo\\commands";
  const agent = defineAgent({ ...echo, forms: { terminal: { ...terminal, commands: { ...commands, dirs: () => [dir] } } } });
  const world = new World({ adapters: [agent], config: { lifecycle: { agents: [{ id: "echo", version: "1.0.0" }] } } });
  world.files.set(`${dir}\\deploy.md`, utf8Encode("Deploy the app\n\nThe command's prompt.\n"));
  const id = "00000000-0000-7000-8000-000000000103";
  await world.open({ id, agent: "echo", agent_version: "1.0.0", terminal: { writable: true, cols: 80, rows: 24 } });
  await world.hook("echo", { event: "SessionStart", session_id: "n-3", transcript_path: "C:\\Users\\Me\\.echo\\sessions\\n-3.jsonl" }, id);
  const phone = await world.connect("phone");
  const snapshot = await phone.subscribe(id);
  expect(snapshot.session.commands?.find((command) => command.name === "deploy")?.description).toBe("Deploy the app");
});
