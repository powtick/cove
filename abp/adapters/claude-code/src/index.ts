/**
 * Agent Bridge Protocol adapter for Claude Code.
 *
 * Two forms:
 *
 * - `terminal`: Claude Code in a terminal the product owns (or one it only
 *   observes). Raw sources are the hooks (see `hooks.ts`), the session record
 *   files under `~/.claude/projects/` (with the sub-agent files and the large
 *   outputs saved next to them), OSC 7501 and the screen. The decoder
 *   (`decoder.ts`) reads them all; the screen rules are in `screen.ts`, the
 *   history and the slash commands in `history.ts`.
 * - `sdk`: Claude Code driven headless over stream-json on stdin/stdout.
 *
 * Read: turns, items, interactions, state, to-dos, commands, goals,
 * history and external sessions. Write (`input.ts`): prompts with file
 * references and images, steering, interrupts, answers (through the held
 * `PermissionRequest` hook or on screen), the permission mode and the effort
 * in place, commands, actions, rewinds and exits; the model changes by a
 * restart, forks are launches. The sdk form is a sketch.
 */

import { ABP_SESSION_ENV, defineAgent, nullDecoder, pathWithin, type SplitResult, splitLines, type TranscriptFile, terminalReferences } from "@agent-bridge/adapter";
import { ok } from "@agent-bridge/protocol";

import { claudeDecoder } from "./decoder.js";
import { commands, history, projectsDir } from "./history.js";
import { AGENT_ID, hooks } from "./hooks.js";
import { input, rewindPlan } from "./input.js";
import { screen } from "./screen.js";
import { mergeLaunchSettings } from "./settings.js";

export { inputPieces } from "@agent-bridge/adapter";
/** Version of the terminal decoder, stamped into provenance. */
export { claudeDecoder, DECODER_VERSION, DECODER_VERSION as TERMINAL_DECODER_VERSION, DONE_QUIET_MS, FINISHED_WAIT_MS, HOOK_SILENCE_MS, RECORD_WAIT_MS } from "./decoder.js";
export { commands, history, projectsDir } from "./history.js";
export * from "./hooks.js";
export { input, rewindPlan } from "./input.js";
export { ATTACHMENT_TYPES, BYPASS_CYCLE_MODES, BYPASS_MODE_CHOICES, CYCLE_MODES, EFFORT_LEVELS, HOOK_EVENTS, LINE_TYPES, recordedMatchText, SYSTEM_SUBTYPES } from "./records.js";
export { parseScreen, SCREEN_RULES, screen } from "./screen.js";
export * from "./settings.js";

/** Version of the SDK decoder, stamped into provenance. */
const SDK_DECODER_VERSION = "0.0.0";

/** The versions whose recorded scenarios pass (`fixtures/claude-code/<version>/`). */
export const TESTED_VERSIONS = ["2.1.322", "2.1.336", "2.1.348"];

/** Large outputs Claude Code saved next to the session record: `<session>/tool-results/<id>.<ext>`. */
const TOOL_RESULT = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/tool-results\/[^/]+$/;
/** A saved output is read in pieces of at most this many bytes. */
const CHUNK = 1024 * 1024;

/**
 * Session record files split into lines; a saved large output (the file
 * the decoder follows as an `attachment`) into pieces of plain text, cut at
 * character boundaries, so that joined they are the output byte for byte.
 */
function split(buffer: Uint8Array, file: TranscriptFile): SplitResult {
  if (file.role !== "attachment") return splitLines(buffer);
  const records: Uint8Array[] = [];
  let start = 0;
  while (start < buffer.length) {
    const end = characterEnd(buffer, start, Math.min(buffer.length, start + CHUNK));
    if (end <= start) break;
    records.push(buffer.slice(start, end));
    start = end;
  }
  return { records, consumed: start };
}

/** The largest end ≤ `end` that does not cut a UTF-8 character; a character cut by the end of the buffer waits for the rest. */
function characterEnd(buffer: Uint8Array, start: number, end: number): number {
  let at = end;
  // A continuation byte at the cut: move back to the first byte of its character.
  while (at > start && at < buffer.length && (buffer[at]! & 0xc0) === 0x80) at--;
  if (at < buffer.length) return at;
  // At the end of the buffer: the last character may still be incomplete.
  let lead = buffer.length - 1;
  while (lead > start && lead > buffer.length - 4 && (buffer[lead]! & 0xc0) === 0x80) lead--;
  const b = buffer[lead]!;
  const size = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
  return lead + size > buffer.length ? lead : buffer.length;
}

export const claudeCode = defineAgent({
  id: AGENT_ID,
  name: "Claude Code",
  manifest: { supported: { min: "2.1.0", below: "3.0.0" }, tested: TESTED_VERSIONS },
  capabilities: {
    // The bridge's own.
    "session.meta@1": { requires: [] },
    "history.fold@1": { requires: [] },
    "sync.filter@1": { requires: [] },
    "interaction.release@1": { requires: [] },
    "item.subagent@1": { versions: { min: "2.1.336" }, requires: ["transcript"] },
    "status.background@1": { versions: { min: "2.1.336" }, requires: ["transcript"] },
    "session.background_wake@1": { versions: { min: "2.1.336" }, requires: ["transcript"] },
    "item.monitor@1": { versions: { min: "2.1.336" }, requires: ["transcript"] },
    "session.agent_message@1": { versions: { min: "2.1.336" }, requires: ["transcript", "screen", "terminal.write", "input:agent_message"], params: { while_running: "queue" } },
    "session.background_stop@1": {
      versions: { min: "2.1.336" },
      requires: ["transcript", "screen", "terminal.write", "input:background_stop"],
      params: { per_task: ["shell", "subagent", "monitor"], stop_all: false },
    },
    "item.full_content@1": { requires: ["transcript"] },
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
    // Read from the agent.
    "session.status@1": { requires: [] },
    // Only once the records show a to-do tool: Claude Code offers one only when the user's setup turns it on (DECISIONS D49).
    "session.todos@1": { requires: ["transcript"], when: [{ fact: "todo_tool", in: ["seen"] }] },
    // Typed into the agent.
    "session.prompt@1": { requires: ["terminal.write", "input:prompt"] },
    // The bridge's queue: a turn's end is known from the Stop hook.
    "session.queue@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    "session.queue_edit@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    // Claude Code queues what is typed while it works and takes it at the next tool boundary.
    "session.steering@1": { requires: ["terminal.write", "hook:UserPromptSubmit", "input:steer"], params: { joins: "tool_boundary" } },
    "session.interrupt@1": { requires: ["terminal.write", "input:interrupt"] },
    "session.commands@1": { requires: ["terminal.write", "input:command"] },
    "session.actions@1": { requires: ["terminal.write", "input:action"] },
    // The mode and the effort are confirmed by the screen.
    "session.config@1": { requires: ["terminal.write", "screen", "input:set_config"] },
    // The rewind view is driven by what the screen shows; "restore code and conversation" puts files back.
    "session.rewind@1": { requires: ["terminal.write", "screen", "input:rewind"], params: { files: true } },
    // A fork is a launch (`--resume … --fork-session`); from an earlier turn the new process rewinds to it.
    "session.fork@1": { requires: ["agent.launch"], params: { at_turn: true } },
    "session.adopt@1": { requires: [] },
    "input.mentions@1": { requires: ["terminal.write", "input:prompt"] },
    "input.attachments@1": {
      requires: ["terminal.write", "input:prompt"],
      params: {
        images: true,
        files: true,
        image_formats: ["image/png", "image/jpeg", "image/gif", "image/webp"],
        image_max_bytes: 5 * 1024 * 1024,
        max_count: 10,
      },
    },
    // Through the held hook (the dialog shows at the same time), or the option's keys on screen.
    "interaction.permission@1": {
      requires: {
        any: [
          ["hook_hold:PermissionRequest", "input:respond"],
          ["screen", "terminal.write", "input:respond"],
        ],
      },
      params: { accepts_reason: true, subagent_source: "hook" },
    },
    // Only through the held hook: its reply carries the answers.
    "interaction.question@1": { requires: ["hook_hold:PermissionRequest", "input:respond"], params: { multi_select: true, multi_question: true, free_text: true } },
    "interaction.edit_input@1": { requires: ["hook_hold:PermissionRequest", "input:respond"] },
    // On screen: plan approval (it picks the next mode too), the MCP form, the folder trust dialog.
    "interaction.plan_approval@1": { requires: ["screen", "terminal.write", "input:respond"] },
    "interaction.form@1": { requires: ["screen", "terminal.write", "input:respond"] },
    "interaction.dialog@1": { requires: ["screen", "terminal.write", "input:respond"] },
  },
  forms: {
    terminal: {
      version: { from: "launch" },
      sources: {
        hooks,
        transcript: {
          roots: ({ home, env }) => [projectsDir(home, env.facts?.claude_config_dir)],
          accepts: (path, { home, env }) => (path.endsWith(".jsonl") || TOOL_RESULT.test(path)) && pathWithin(path, [projectsDir(home, env.facts?.claude_config_dir)]),
          // Sub-agent records sit next to the main file, in `<session>/subagents/`.
          watch: (main) => [`${main.replace(/\.jsonl$/, "")}/subagents`],
          // Only the sub-agent records of this session.
          belongs: (main, path) => path.startsWith(`${main.replace(/\.jsonl$/, "")}/`),
          split,
        },
        // Claude Code reports OSC 7501 status only after its support probe was answered.
        osc: { answerProbe: true },
        screen,
      },
      decoder: ({ name }) => claudeDecoder(name),
      input,
      references: terminalReferences,
      rewindPlan,
      // Answering the kitty keyboard query would type a stray `u` into the input box.
      terminal: { answer: { kitty_keyboard: "never" } },
      history,
      commands,
      launch: (request) => {
        const args: string[] = [];
        if (request.mode === "new") args.push("--session-id", request.native_session ?? request.abp_session);
        else if (request.native_session !== undefined) args.push("--resume", request.native_session, ...(request.mode === "fork" ? ["--fork-session"] : []));
        if (request.config?.model !== undefined) args.push("--model", request.config.model);
        if (request.config?.effort !== undefined) args.push("--effort", request.config.effort);
        if (request.config?.mode === "bypassPermissions") args.push("--allow-dangerously-skip-permissions");
        if (request.config?.mode !== undefined) args.push("--permission-mode", request.config.mode);
        args.push(...(request.args ?? []));
        const merged = mergeLaunchSettings(args);
        if (!merged.ok) return merged;
        return ok({ program: "claude", args: merged.value.args, env: { ...request.env, [ABP_SESSION_ENV]: request.abp_session }, ...(request.cwd === undefined ? {} : { cwd: request.cwd }) });
      },
    },
    sdk: {
      launch: (request) => {
        const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
        if (request.native_session !== undefined) args.push("--session-id", request.native_session);
        args.push(...(request.args ?? []));
        const merged = mergeLaunchSettings(args);
        if (!merged.ok) return merged;
        return ok({
          program: "claude",
          args: merged.value.args,
          env: { ...request.env },
          ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
          framing: "json_lines",
        });
      },
      framing: "json_lines",
      // TODO: decode stream-json messages (both directions) into events.
      decoder: () => nullDecoder(SDK_DECODER_VERSION),
      // TODO: input step machines that write stream-json user and control messages.
      input: {},
    },
  },
});

export default claudeCode;
