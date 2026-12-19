/**
 * Agent Bridge Protocol adapter for Codex.
 *
 * Two forms:
 *
 * - `terminal`: Codex in a terminal the product owns (or one it only
 *   observes). Raw sources are the forwarding hooks in `$CODEX_HOME/hooks.json`
 *   (see `hooks.ts`), the rollout files under
 *   `$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/` (a thread's later segments and
 *   its sub-agents' files with them), OSC 7501 and the screen. The decoder
 *   (`decoder.ts`) reads them all; the screen rules are in `screen.ts`, the
 *   history and the slash commands in `history.ts`.
 * - `appServer`: Codex's own server, `codex app-server` (a later phase).
 *
 * Read: turns, items, interactions, state, to-dos, commands, goals, reviews,
 * history and external sessions. Write (`input.ts`): prompts with file
 * references and images, steering, interrupts, answers on screen
 * (approvals, questions, the plan menu, startup screens), the model, the
 * effort, the permissions and plan mode in place, commands, actions,
 * rewinds and exits; forks are launches.
 */

import { ABP_SESSION_ENV, defineAgent, dirName, nullDecoder, pathWithin, terminalReferences } from "@agent-bridge/adapter";
import { ok } from "@agent-bridge/protocol";

import { codexDecoder } from "./decoder.js";
import { commands, history, sessionsDir } from "./history.js";
import { AGENT_ID, hooks } from "./hooks.js";
import { input, rewindPlan } from "./input.js";
import { PERMISSION_PRESETS, threadOf } from "./records.js";
import { screen } from "./screen.js";

export { inputMatchText, inputPieces } from "@agent-bridge/adapter";
export { codexDecoder, DECODER_VERSION, MODE_CHOICES } from "./decoder.js";
export { commands, history, sessionsDir } from "./history.js";
export * from "./hooks.js";
export { input, rewindPlan } from "./input.js";
export {
  type ApplyPatchEntry,
  cellCalls,
  EFFORT_LEVELS,
  HOOK_EVENTS,
  ITEM_TYPES,
  LINE_TYPES,
  lineKey,
  PERMISSION_PRESETS,
  PLAN_FEEDBACK,
  parseApplyPatch,
  permissionPreset,
  rolloutName,
} from "./records.js";
export { parseScreen, pickerOf, rewindSelection, SCREEN_RULES, screen } from "./screen.js";

/** Version of the app-server decoder. */
const APP_SERVER_DECODER_VERSION = "0.0.0";

/** The versions whose recorded scenarios pass (`fixtures/codex/<version>/`). */
export const TESTED_VERSIONS = ["0.167.0", "0.177.3", "0.177.4", "0.179.0"];

const pad = (n: number) => String(n).padStart(2, "0");

/** Launch arguments for a permission preset (or `<approval>/<sandbox>`). */
function permissionArgs(mode: string): string[] {
  const preset = PERMISSION_PRESETS.find((p) => p.value === mode);
  if (preset) return ["-a", preset.approval, "-s", preset.sandbox, ...(preset.reviewer === "user" ? [] : ["-c", `approvals_reviewer=${preset.reviewer}`])];
  const [approval, sandbox] = mode.split("/");
  return approval && sandbox ? ["-a", approval, "-s", sandbox] : [];
}

export const codex = defineAgent({
  id: AGENT_ID,
  name: "Codex",
  manifest: { supported: { min: "0.160.0", below: "1.0.0" }, tested: TESTED_VERSIONS },
  capabilities: {
    // The bridge's own.
    "session.meta@1": { requires: [] },
    "history.fold@1": { requires: [] },
    "sync.filter@1": { requires: [] },
    "interaction.release@1": { requires: [] },
    "item.subagent@1": { versions: { min: "0.177.3" }, requires: ["transcript", "hook:SubagentStart"] },
    "status.background@1": { versions: { min: "0.177.3" }, requires: ["transcript", "hook:PreToolUse"] },
    "session.background_stop@1": {
      versions: { min: "0.177.3" },
      requires: ["transcript", "hook:PreToolUse", "screen", "terminal.write", "input:background_stop"],
      params: { per_task: [], stop_all: true },
    },
    "item.full_content@1": { requires: ["transcript"] },
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
    // Read from the agent.
    "session.status@1": { requires: [] },
    "session.todos@1": { requires: ["transcript"], when: [{ fact: "todo_tool", in: ["seen"] }] },
    // Typed into the agent.
    "session.prompt@1": { requires: ["terminal.write", "input:prompt"] },
    // The bridge's queue: a turn's end is known from the record and the Stop hook.
    "session.queue@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    "session.queue_edit@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    // Enter while Codex works joins the running turn at once.
    "session.steering@1": { requires: ["terminal.write", "hook:UserPromptSubmit", "input:steer"], params: { joins: "immediate" } },
    "session.interrupt@1": { requires: ["terminal.write", "input:interrupt"] },
    "session.commands@1": { requires: ["terminal.write", "input:command"] },
    "session.actions@1": { requires: ["terminal.write", "input:action"] },
    // All settings apply now and are confirmed by the screen: the model and the effort through the `/model` picker
    // for this session only, the permissions through `/permissions`, plan mode with Shift+Tab.
    "session.config@1": { requires: ["terminal.write", "screen", "input:set_config"] },
    // The transcript view (Esc Esc) goes back in the conversation; files stay as they are.
    "session.rewind@1": { requires: ["terminal.write", "screen", "input:rewind"], params: { files: false } },
    // A fork is a launch (`codex fork`); from an earlier turn the new process rewinds to it.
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
    // On screen only: the permission hook runs before the dialog, so it is not held; Esc says no and ends the turn.
    "interaction.permission@1": { requires: ["screen", "terminal.write", "input:respond"], params: { accepts_reason: false, subagent_source: "hook" } },
    // Asynchronous questions take ordinary prompts. The nested picker on 0.177.4 is verified at the terminal only.
    "interaction.question@1": { versions: { below: "0.177.3" }, requires: ["screen", "terminal.write", "input:respond"], params: { multi_select: false, multi_question: true, free_text: true } },
    // The plan menu; telling Codex what to change (`PLAN_FEEDBACK`, `requires_text`) is its row that says no, then the feedback as the next message.
    "interaction.plan_approval@1": { requires: ["screen", "terminal.write", "input:respond"] },
    // Startup screens: trust the folder, trust the hooks.
    "interaction.dialog@1": { requires: ["screen", "terminal.write", "input:respond"] },
  },
  forms: {
    terminal: {
      version: { from: "launch" },
      sources: {
        hooks,
        transcript: {
          roots: ({ home, env }) => [sessionsDir(home, env.facts)],
          accepts: (path, { home, env }) => path.endsWith(".jsonl") && pathWithin(path, [sessionsDir(home, env.facts)]),
          // New segments go into the directory of the day they start in, by the
          // local date: the product gives the UTC offset as the fact
          // `utc_offset_minutes` (UTC without it).
          watch: (main, { now_ms, env }) => {
            const offset = Number(env.facts?.utc_offset_minutes ?? 0);
            const day = new Date(now_ms + (Number.isFinite(offset) ? offset : 0) * 60_000);
            const dir = dirName(main);
            const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
            const root = dir.split(/[\\/]/).slice(0, -3).join(sep);
            return [dir, `${root}${sep}${day.getUTCFullYear()}${sep}${pad(day.getUTCMonth() + 1)}${sep}${pad(day.getUTCDate())}`];
          },
          // A date directory holds every session's files: only segments of the same thread belong.
          belongs: (main, path) => {
            const thread = threadOf(main);
            return thread !== undefined && threadOf(path) === thread;
          },
        },
        // Codex reports OSC 7501 without being probed.
        osc: { answerProbe: false },
        screen,
      },
      decoder: ({ name, profile }) => codexDecoder(name, profile.agent_version),
      input,
      references: terminalReferences,
      rewindPlan,
      terminal: { answer: {} },
      history,
      commands,
      launch: (request) => {
        // Without --no-daemon Codex may run in a shared server, and hooks would not see ABP_SESSION_ID.
        const args = ["--no-daemon", "-c", "check_for_update_on_startup=false", "-c", "model_reasoning_summary=detailed"];
        if (request.mode === "resume" && request.native_session !== undefined) args.unshift("resume", request.native_session);
        if (request.mode === "fork" && request.native_session !== undefined) args.unshift("fork", request.native_session);
        if (request.config?.model !== undefined) args.push("-m", request.config.model);
        if (request.config?.effort !== undefined) args.push("-c", `model_reasoning_effort=${request.config.effort}`);
        if (request.config?.mode !== undefined) args.push(...permissionArgs(request.config.mode));
        args.push(...(request.args ?? []));
        return ok({ program: "codex", args, env: { ...request.env, [ABP_SESSION_ENV]: request.abp_session }, ...(request.cwd === undefined ? {} : { cwd: request.cwd }) });
      },
    },
    appServer: {
      launch: (request) =>
        ok({ program: "codex", args: ["app-server", ...(request.args ?? [])], env: { ...request.env }, ...(request.cwd === undefined ? {} : { cwd: request.cwd }), framing: "jsonrpc_lines" }),
      framing: "jsonrpc_lines",
      // A later phase: handshake, decoder and step machines over JSON-RPC.
      decoder: () => nullDecoder(APP_SERVER_DECODER_VERSION),
      input: {},
    },
  },
});

export default codex;
