/**
 * What the recorder (`bun run record claude`, tools/dev/src/record) knows
 * about Claude Code: its isolated home and launch, the hooks the recordings
 * add for decoders to come, the record lines that carry its own prompts, and
 * how the standard scenarios talk to it.
 *
 * Only types come from the recorder; its helpers arrive in the kit.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOOK_AGENT_HEADER, HOOK_TOKEN_HEADER, type HookEndpoint } from "@agent-bridge/adapter";
import { base64Decode, knownItemBody } from "@agent-bridge/protocol";
import type { RecordKit, RecordProfile } from "../../../tools/dev/src/record/profile.js";
import claudeCode, { hooks } from "../src/index.js";
import { backgroundScenarios } from "./background-record.js";

/** Hook events recorded beyond the adapter's own: the scenarios wait for `Notification` (a dialog left open). */
const EXTRA_HOOKS = ["Notification"];

/** Record lines that carry Claude Code's own prompts and tool definitions: kept as shapes, without the text. */
const BLOB_LINES = new Set(["api-request-blob", "api-request-shape", "api-request"]);
const BLOB_ATTACHMENTS = new Set(["deferred_tools_delta", "deferred_tools_record", "agent_listing_delta", "skill_listing", "mcp_instructions_delta", "prompt_snapshot"]);

/** Claude Code's way of naming a project directory: every character but letters and digits becomes `-`. */
const projectName = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");

/** The http hooks of the extra events. */
function extraHooks(endpoint: HookEndpoint): Record<string, unknown[]> {
  const headers = { [HOOK_TOKEN_HEADER]: endpoint.token, [HOOK_AGENT_HEADER]: "claude-code" };
  return Object.fromEntries(EXTRA_HOOKS.map((event) => [event, [{ hooks: [{ type: "http", url: endpoint.url, headers, timeout: 5 }] }]]));
}

/** Hold the foreground command until Claude Code has queued the uploaded image. */
function steerWithImage({ capture, pipe, observed }: RecordKit["background"]) {
  return capture("steer-with-image", "A client sends a queued text and image immediately during a foreground tool call.", async (r) => {
    const release = pipe(r, "gate");
    const mark = r.oscMark();
    const hooks = r.hookMark();
    await r.submit("Run 'cat gate' once in the foreground with Bash. This named pipe is controlled by the test. Reply only with its output.");
    await r.toolRunning(mark, hooks);
    await r.snap("working");

    const upload = join(r.ws.parent, "pixel.png");
    writeFileSync(upload, base64Decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC")!);
    const ref = "pixel-1";
    r.uploads.set(ref, upload);
    const input = { session: r.main, input_id: "steer-image" };
    const text = "Also add the word PIXEL after the output.";
    const parts = [
      { type: "text", text },
      { type: "image", ref, mime: "image/png", name: "pixel.png" },
    ];
    const queued = (await r.client("session/prompt", { ...input, parts, when_busy: "queue" })) as { state: string };
    if (queued.state !== "queued") throw new Error(`expected a queued image, got ${queued.state}`);
    await r.client("input/send_now", input);
    await observed(r, /"operation":"enqueue".*PIXEL/);
    await r.snap("steered");
    await release("DONE");
    await r.turnDone(mark, hooks);
    const phone = await r.phone();
    await r.rec.until("the image delivered as a steer", () => {
      const snapshot = phone.engine.session(r.main);
      if (!snapshot || snapshot.inputs.some((i) => i.id === input.input_id)) return false;
      return snapshot.items.some(({ body }) => {
        const message = knownItemBody(body);
        if (message?.type !== "user_message" || message.input_id !== input.input_id || message.delivery !== "steer") return false;
        return message.text.startsWith(text) && message.attachments?.some((a) => a.kind === "image" && a.ref === ref && a.mime === "image/png");
      });
    });
  });
}

export default function record(kit: RecordKit): RecordProfile {
  const settingsPath = (home: string) => join(home, ".claude", "settings.json");

  const transform = kit.jsonLines((r) => {
    if (typeof r.type === "string" && BLOB_LINES.has(r.type)) return kit.omitLong(r, 300, 1500) as Record<string, unknown>;
    const attachment = r.attachment as { type?: string } | undefined;
    if (r.type === "attachment" && attachment?.type && BLOB_ATTACHMENTS.has(attachment.type)) return kit.omitLong(r, 300, 1500) as Record<string, unknown>;
    // What an attachment adds to the model's context, in Claude Code's words (its own reminder texts).
    if (r.type === "attachment" && Array.isArray(r.rendered)) return { ...r, rendered: kit.omitLong(r.rendered, 300) };
    // Thinking signatures are opaque.
    const message = r.message as { content?: unknown } | undefined;
    const signed = (c: unknown): c is { signature: string } => typeof (c as { signature?: unknown } | null)?.signature === "string";
    if (r.type === "assistant" && Array.isArray(message?.content) && message.content.some(signed)) {
      return { ...r, message: { ...message, content: message.content.map((c) => (signed(c) ? { ...c, signature: kit.omitLong(c.signature, 100) } : c)) } };
    }
    return undefined;
  });

  const profile: RecordProfile = {
    scenarios: [steerWithImage(kit.background), ...backgroundScenarios(kit.background)],
    adapter: claudeCode,
    short: "claude",
    program: () => realpathSync(join(kit.realHome(), ".local/bin/claude")),
    model: () => ({ args: ["--effort", "low"], label: "deepseek-flash[1m] low (the gateway's current Flash alias)" }),
    setup(lab, endpoint) {
      const config = join(lab.home, ".claude");
      if (!existsSync(join(config, ".claude.json"))) {
        kit.put(join(config, ".claude.json"), `${JSON.stringify({ hasCompletedOnboarding: true, autoUpdates: false, theme: "dark", projects: {} }, null, 2)}\n`);
      }
      // No animations by default (a launch that keeps them says so in its own settings).
      const path = settingsPath(lab.home);
      const settings = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
      const global = hooks.config(endpoint).hooks;
      kit.put(path, `${JSON.stringify({ ...settings, cleanupPeriodDays: 3650, prefersReducedMotion: true, hooks: { ...(global as Record<string, unknown>), ...extraHooks(endpoint) } }, null, 2)}\n`);
      kit.put(join(config, "abp-hook-endpoint"), `${endpoint.url}\n${endpoint.token}\n`, 0o600);
      return [];
    },
    prepare(lab, ws, trusted) {
      const path = join(lab.home, ".claude", ".claude.json");
      const state = JSON.parse(readFileSync(path, "utf8")) as { projects?: Record<string, unknown> };
      // Claude Code names the workspace by its resolved path (`/private/tmp/...` on macOS).
      const project = { hasTrustDialogAccepted: trusted, allowedTools: [] };
      const cwd = realpathSync(ws.cwd);
      state.projects = { ...state.projects, [ws.cwd]: project, ...(cwd === ws.cwd ? {} : { [cwd]: project }) };
      kit.put(path, `${JSON.stringify(state, null, 2)}\n`);
    },
    // No auto memory: a scenario's "remember X" must not become a memory file that later sessions read.
    // Its per-uid temp directory (otherwise `/tmp/claude-<uid>`, where the host keeps other sessions' work) is the lab's.
    // A fixed environment override prevents the session-only effort change.
    env: (lab, { CLAUDE_CODE_EFFORT_LEVEL: _fixed, ...secretEnv }, o) => ({
      ...secretEnv,
      CLAUDE_CONFIG_DIR: join(lab.home, ".claude"),
      DISABLE_AUTOUPDATER: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_TMPDIR: join(lab.lab, "tmp"),
      ...o.env,
    }),
    motion: "the setting prefersReducedMotion",
    facts: () => ({}),
    // A fresh configuration starts in auto mode; recordings pin the manual mode and allow tools by rule where no prompt is wanted.
    args: (_ws, o) => [
      "--settings",
      JSON.stringify({ prefersReducedMotion: o.motion !== "default" }),
      "--permission-mode",
      "default",
      ...(o.permissions === "allow" ? ["--allowedTools", "Bash Edit Write Read Glob Grep"] : []),
      ...(o.extra ?? []),
    ],
    hookEvents: [...claudeCode.forms.terminal!.sources.hooks!.required.map((h) => h.event), ...EXTRA_HOOKS],
    transform,
    scrub: (lab, ws) => {
      // The project directory is named after the resolved workspace: the recorder turns placeholders back into the path the
      // transcript file is really under.
      const cwd = realpathSync(ws.cwd);
      const real = projectName(cwd);
      return [
        { from: real, to: projectName("/path/to/repo"), reverse: true },
        ...(cwd === ws.cwd ? [] : [{ from: projectName(ws.cwd), to: projectName("/path/to/repo") }]),
        { from: projectName(lab.home), to: projectName("/path/to/user") },
      ];
    },
    // Sandboxed tools can still report the host's per-user temporary directory in errors.
    patterns: [
      { pattern: /(?:\/private)?\/var\/folders\/[\w-]+\/[\w-]+(?:\/T)?/g, to: "/path/to/tmp" },
      // A goal can prompt the model to guess a workspace under a different home.
      { pattern: /\/(?:Users\/|home\/(?!\.))[A-Za-z0-9._-]+/g, to: "/path/to/other-home" },
    ],
    configFiles: (lab) => [settingsPath(lab.home)],
    configNoise: /numStartups|lastSessionId|tipsHistory|"last/,
    commandFile: (_lab, ws, name) => join(ws.cwd, ".claude", "commands", `${name}.md`),
    ready: (screen) => /^❯/m.test(screen) && !/Do you want to|Enter to select|Esc to cancel/i.test(screen),
    nativeId: (payload) => (typeof payload.session_id === "string" ? payload.session_id : undefined),
    beforeCreate(r) {
      // Claude Code takes the bridge's session id as its own and refuses one an earlier recording in this home used.
      const projects = join(r.lab.home, ".claude", "projects");
      if (!existsSync(projects)) return;
      for (const dir of readdirSync(projects)) {
        for (const name of readdirSync(join(projects, dir))) if (name.startsWith("00000000-0000-7000-8000-")) rmSync(join(projects, dir, name), { recursive: true, force: true });
      }
    },
    mcp: (_r, server) => ["--mcp-config", JSON.stringify({ mcpServers: { form: { command: server.command, args: server.args } } }), "--allowedTools", "mcp__form__ask_details"],
    async exit(r, s) {
      // The Stop hook precedes the idle report. Until then Ctrl-C interrupts the turn.
      if (r.p(s).state === "working") await r.ready(5000, s).catch(() => undefined);
      await kit.quitWithCtrlC(r, s, /again to exit/i);
      // With work in the background Claude Code asks first: stop it and exit.
      await r.waitScreen(/Background work is running/, 3_000, s).then(
        () => r.keysTo(s, "1"),
        () => undefined,
      );
      await r.exited(20_000, s);
    },
    hide: { dirs: [".claude", ".cache/claude", "/tmp/.claude", "Library/Caches/claude-cli-nodejs"], files: [".claude.json", "CLAUDE.md", "/tmp/CLAUDE.md"] },
    instructions: [".claude/CLAUDE.md", "/tmp/.claude/CLAUDE.md"],
    dialect: {
      hooks: { prompt: ["UserPromptSubmit"], stop: "Stop", tool: "PreToolUse", compacted: "PostCompact", notification: "Notification" },
      allow: (r) => r.choose(/^(Yes|Allow)\b(?!, and)/i),
      deny: (r) => r.choose(/^(No|Deny|Cancel)\b/i),
      steerKey: "enter",
      queueKey: "enter",
      queueAtToolBoundary: true,
      words: {
        question: "AskUserQuestion tool",
        todo: "task tools (TaskCreate, TaskUpdate)",
        subagent: "Use the Agent tool (a sub-agent) to run the shell command `echo from-subagent` and report its output. Then reply with that output only.",
        background: "in the background (run_in_background)",
      },
      question: { multi: true },
      // The answers are sent from the Submit tab (→), which asks to submit them.
      async submitMulti(r) {
        r.keys("right");
        await r.quiet(600, 10_000).catch(() => undefined);
        await r.snap("review");
        r.keys(r.option(/^Submit/i) ?? "enter");
      },
      // Tab opens the amend field of the "Yes" option, where the instruction is typed.
      async amend(r, instruction) {
        r.keys("tab");
        await r.rec.until("the amend field", () => /Yes, ?$|Yes,\s*$/m.test(r.screen()) || !/tab to amend/i.test(r.screen()), 5000).catch(() => undefined);
        await r.p().emulator.drained();
        await r.snap("amend");
        r.type(instruction);
        await r.waitScreen(/amended\.txt instead/, 10_000);
        await r.snap("amend-typed");
      },
      dialogShown: (screen) => /^\s*[❯›>]?\s*\d+\.\s+\S/m.test(screen) || /\(y\)|Press enter|enter Confirm|Enter to/i.test(screen),
      async planMode(r) {
        for (let i = 0; i < 4 && !/plan mode on/i.test(r.screen()); i++) {
          r.keys("shift+tab");
          await r.quiet(400, 10_000).catch(() => undefined);
        }
      },
      async planApproval(r, ask) {
        let mark = await r.untilDialog(ask, "plan-dialog");
        await r.choose(/manually approve/i);
        r.note("first plan: the option that approves with manual approval of edits");
        await r.afterAnswer(mark, "approved-manual");
        await r.planMode();
        mark = await r.untilDialog("Plan how to append the line again to plan.txt. One step is enough; do not ask me questions.", "plan-dialog-2");
        await r.choose(/^Yes\b/i);
        r.note("second plan: option 1 (the agent's preferred mode)");
        await r.afterAnswer(mark, "approved-1");
      },
      async planFeedback(r, ask) {
        const mark = await r.untilDialog(ask, "plan-dialog");
        await r.choose(/what to change/i);
        await r.quiet(600);
        r.type("Use the word revised instead.");
        await r.quiet(400);
        r.keys("enter");
        await r.waitOsc(["working", "blocked"], mark, 60_000);
        await r.waitOsc(["done", "idle", "blocked"], mark + 1, 240_000);
        await r.quiet();
        await r.snap("after-feedback");
        if (r.p().state === "blocked") {
          r.keys("escape");
          await r.quiet(800);
        }
        await r.ready(240_000).catch(() => r.keys("escape"));
      },
      rewind: { view: /Rewind/, list: /^\s*Rewind\s*$/, restore: true },
      clearInput: ["ctrl+u"],
      exitCommand: "/exit",
      localCommand: "/context",
      async trust(r) {
        if (kit.option(r.screen(), /trust this folder/i)) return r.choose(/trust this folder/i);
        r.keys("down");
        await r.quiet(300, 5000).catch(() => undefined);
        r.keys("enter");
      },
      async setMode(r) {
        r.keys("shift+tab");
        await r.quiet(800);
      },
      otherMode: "plan",
      modelPicker: "/model",
      otherModel: "sonnet",
      effort: { command: "/effort" },
      fork: "launch",
      form: { next: "down", toButton: "down" },
      todos: { env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }, note: "claude: launched with CLAUDE_CODE_ENABLE_TODO_TOOLS=1 (without it the session has no to-do tool)" },
      suggestions: { env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "1" }, note: "claude: launched with CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1 (without it the session makes no suggestions)" },
      skip: { "usage-limit": "❌ not exposed" },
    },
  };
  return profile;
}
