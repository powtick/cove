/**
 * Agent Bridge Protocol adapter for agy.
 *
 * One form, `terminal`: agy in a terminal the product owns (or one it only
 * observes). Raw sources: forwarding command hooks installed into a hooks
 * file (see `hooks.ts`), the session record file
 * `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`
 * (the file hooks name; a sub-agent's file is followed once its parent's
 * call names it), OSC 7501, which agy reports only after its support probe
 * was answered, and the screen. The decoder (`decoder.ts`) reads them all;
 * the screen rules are in `screen.ts`, the history and the slash commands in
 * `history.ts`.
 *
 * Read: turns, items, interactions (permission requests, questions, the
 * plan review, startup screens), state, commands, history and external
 * sessions. Write (`input.ts`): prompts with file references and attachments,
 * steering, interrupts, answers on screen, the agent mode in place (the
 * model and the effort by restarting), commands, actions, rewinds, forks
 * (`/fork` in a process resumed on the original) and exits.
 */
import { ABP_SESSION_ENV, defineAgent, pathWithin, terminalReferences, underHome } from "@agent-bridge/adapter";
import { isJsonObject, ok, parseJson } from "@agent-bridge/protocol";

import { agyDecoder } from "./decoder.js";
import { brainDir, commands, conversationOfPath, history } from "./history.js";
import { AGENT_ID, hooks } from "./hooks.js";
import { input, rewindPlan } from "./input.js";
import { splitModel } from "./records.js";
import { screen } from "./screen.js";

export { agyDecoder, agyMatchText, BYPASS_MODE_CHOICES, DECODER_VERSION } from "./decoder.js";
export { commands, history, transcriptPath } from "./history.js";
export * from "./hooks.js";
export { input, rewindPlan } from "./input.js";
export { EFFORT_LEVELS, HOOK_EVENTS, LAUNCH_MODES, MODES, modelOfLabel, STEP_TYPES, splitModel, userInput } from "./records.js";
export { forkedFrom, parseScreen, rewindView, screen } from "./screen.js";

/** The versions whose recorded scenarios pass (`fixtures/agy/<version>/`). */
export const TESTED_VERSIONS = ["1.5.21", "1.5.30", "1.5.31", "1.5.32", "1.6.0", "1.6.7"];

export const agy = defineAgent({
  settings: {
    path: (home) => underHome(home, ".gemini/antigravity-cli/settings.json"),
    facts(contents) {
      const parsed = parseJson(contents);
      return { agy_submit: parsed.ok && isJsonObject(parsed.value) && parsed.value.queuedMessages === "send-immediately" ? "steer" : "queue" };
    },
  },
  id: AGENT_ID,
  name: "agy",
  manifest: { supported: { min: "1.5.0", below: "2.0.0" }, tested: TESTED_VERSIONS },
  capabilities: {
    // The bridge's own.
    "session.meta@1": { requires: [] },
    "history.fold@1": { requires: [] },
    "sync.filter@1": { requires: [] },
    "interaction.release@1": { requires: [] },
    "item.subagent@1": { versions: { min: "1.5.30" }, requires: ["transcript"] },
    "status.background@1": { versions: { min: "1.5.30" }, requires: ["transcript"] },
    "session.background_wake@1": { versions: { min: "1.5.30" }, requires: ["transcript"] },
    "item.schedule@1": { versions: { min: "1.5.30" }, requires: ["transcript"] },
    "session.background_stop@1": {
      versions: { min: "1.5.30" },
      requires: ["transcript", "screen", "terminal.write", "input:background_stop"],
      params: { per_task: ["shell", "schedule"], stop_all: false },
    },
    "item.full_content@1": { requires: ["transcript"] },
    "terminal.view@1": { requires: ["terminal.read"] },
    "terminal.input@1": { requires: ["terminal.write"] },
    // Read from the agent.
    "session.status@1": { requires: [] },
    "session.todos@1": { requires: ["transcript"], when: [{ fact: "todo_tool", in: ["seen"] }] },
    // Typed into the agent.
    "session.prompt@1": { requires: ["terminal.write", "input:prompt"] },
    "session.queue@1": { params: { recall: "all", joins: "next_turn", interrupt: "return" }, requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    "session.queue_edit@1": { requires: ["terminal.write", "hook:Stop", "input:prompt"] },
    // Alt+M sends the text into the running turn; the agent reads it after the step it is on.
    "session.steering@1": { requires: ["terminal.write", "input:steer"], params: { joins: "tool_boundary" } },
    "session.interrupt@1": { requires: ["terminal.write", "input:interrupt"] },
    "session.commands@1": { requires: ["terminal.write", "input:command"] },
    // `/compact` and `/clear` (agy has no goals and no review command).
    "session.actions@1": { requires: ["terminal.write", "input:action"] },
    // The agent mode applies now (Shift+Tab, confirmed by the status line); the model and the effort by restarting.
    "session.config@1": { requires: ["terminal.write", "screen", "input:set_config"] },
    // The rewind view (`/rewind`) goes back in the conversation; files stay as they are.
    "session.rewind@1": { requires: ["terminal.write", "screen", "input:rewind"], params: { files: false } },
    // A fork is a process resumed on the original that types `/fork`; from an earlier turn it then rewinds.
    "session.fork@1": { requires: ["agent.launch"], params: { at_turn: true } },
    "session.adopt@1": { requires: [] },
    "input.mentions@1": { requires: ["terminal.write", "input:prompt"] },
    "input.attachments@1": {
      requires: ["terminal.write", "input:prompt"],
      params: {
        images: true,
        files: true,
        image_formats: ["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"],
        image_max_bytes: 5 * 1024 * 1024,
        max_count: 10,
      },
    },
    // On screen only (no permission hook): the option's number; a no ends the turn, and no reason can go with it.
    "interaction.permission@1": { requires: ["screen", "terminal.write", "input:respond"], params: { accepts_reason: false, subagent_source: "screen_only" } },
    // `ask_question`: several questions at once, one or several choices each, or a typed answer (`Write-in...`).
    "interaction.question@1": { requires: ["screen", "terminal.write", "input:respond"], params: { multi_select: true, multi_question: true, free_text: true, skip_questions: true } },
    // The plan review panel: `y` or `n`; the option that rejects takes feedback (`requires_text`), sent as the next message.
    "interaction.plan_approval@1": { requires: ["screen", "terminal.write", "input:respond"] },
    // Startup screens: trust the folder, the first-run screens.
    "interaction.dialog@1": { requires: ["screen", "terminal.write", "input:respond"] },
  },
  forms: {
    terminal: {
      version: { from: "launch" },
      sources: {
        hooks,
        transcript: {
          roots: ({ home }) => [brainDir(home)],
          // Only the complete record file of a conversation's directory.
          accepts: (path, { home }) => conversationOfPath(path) !== undefined && pathWithin(path, [brainDir(home)]),
        },
        // agy reports OSC 7501 status only after its support probe was answered (a late answer works too).
        osc: { answerProbe: true },
        screen,
      },
      decoder: ({ name, profile }) => agyDecoder(name, profile.agent_version),
      input,
      references: terminalReferences,
      rewindPlan,
      // agy works with every standard answer; it does not need the Kitty keyboard query answered.
      terminal: { answer: {} },
      history,
      commands,
      launch: (request) => {
        const args: string[] = [];
        // A resume continues the conversation; a fork resumes the original, and the bridge types `/fork` there.
        if ((request.mode === "resume" || request.mode === "fork") && request.native_session !== undefined) args.push("--conversation", request.native_session);
        // The effort is the last part of a model id (`gemini-4-neon-low`): a model and an effort together are one id.
        const model = request.config?.model;
        const effort = request.config?.effort;
        if (model !== undefined) {
          const { family, effort: own } = splitModel(model);
          const level = effort ?? own;
          args.push("--model", level === undefined ? model : `${family}-${level}`);
        } else if (effort !== undefined) args.push("--effort", effort);
        // agy has no flag for the default mode; `--mode` takes accept-edits, auto or plan,
        // while `bypass` launches with `--dangerously-skip-permissions`.
        if (request.config?.mode === "bypass") args.push("--dangerously-skip-permissions");
        else if (request.config?.mode !== undefined && request.config.mode !== "default") args.push("--mode", request.config.mode);
        args.push(...(request.args ?? []));
        return ok({ program: "agy", args, env: { ...request.env, [ABP_SESSION_ENV]: request.abp_session }, ...(request.cwd === undefined ? {} : { cwd: request.cwd }) });
      },
      // agy renders `--dangerously-skip-permissions` identically to `--mode auto` on its status line;
      // record bypass launches (and later transitions off bypass) so the decoder can distinguish them.
      recordLaunchConfig: (config, previous) => {
        if (config.mode === "bypass") return { mode: "bypass" };
        if (previous?.some((c) => c.id === "mode" && (c.value === "bypass" || c.choices?.some((choice) => choice.value === "bypass")))) {
          return { mode: config.mode ?? "default" };
        }
        return undefined;
      },
    },
  },
});

export default agy;
