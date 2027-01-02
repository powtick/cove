/**
 * What the recorder (`bun run record codex`, tools/dev/src/record) knows
 * about Codex: its isolated `CODEX_HOME` with every hook event forwarded,
 * its launch (approval policy and sandbox per scenario, no animations), the
 * record lines that carry its own instructions, the account details it shows,
 * and how the standard scenarios talk to it.
 *
 * Only types come from the recorder; its helpers arrive in the kit.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { forwardCommand } from "@agent-bridge/adapter";
import type { AgentLab, RecordKit, RecordProfile, Run } from "../../../tools/dev/src/record/profile.js";
import codex, { parseScreen, pickerOf } from "../src/index.js";
import { backgroundScenarios } from "./background-record.js";

/** Every Codex hook event, forwarded: the adapter's own four and the rest. */
const HOOKS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreModelRequest",
  "PostModelRequest",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "Stop",
  "Interrupt",
  "PreCompact",
  "PostCompact",
  "SubagentStart",
  "SubagentStop",
  "SessionEnd",
];

/** The native binary's package and vendor target, per platform and architecture. */
const VENDOR: Readonly<Record<string, readonly [name: string, target: string]>> = {
  "darwin-arm64": ["codex-darwin-arm64", "aarch64-apple-darwin"],
  "darwin-x64": ["codex-darwin-x64", "x86_64-apple-darwin"],
  "linux-arm64": ["codex-linux-arm64", "aarch64-unknown-linux-musl"],
  "linux-x64": ["codex-linux-x64", "x86_64-unknown-linux-musl"],
};

/** The native binary's directory, behind the npm wrapper. A copy pinned for a recording run is named by ABP_RECORD_CODEX (inside the lab, so the sandbox sees it). */
function vendor(): string {
  const pinned = process.env.ABP_RECORD_CODEX;
  if (pinned !== undefined) return pinned;
  const wrapper = realpathSync(Bun.which("codex", { PATH: process.env.PATH ?? "" }) ?? "codex");
  // Recording runs on Linux or macOS (`sandboxPlatform`); anything else uses the x64 Linux package.
  const [name, target] = VENDOR[`${process.platform}-${process.arch}`] ?? VENDOR["linux-x64"]!;
  return join(wrapper, "../../node_modules/@openai", name, "vendor", target);
}

/** A directory with the names Codex runs itself under on Linux (arg0 dispatch), pointing at its binary. macOS runs its own sandbox. */
function helpers(lab: AgentLab): string {
  const dir = join(lab.root, "bin");
  if (process.platform !== "linux") return dir;
  mkdirSync(dir, { recursive: true });
  for (const name of ["codex-linux-sandbox", "apply_patch", "applypatch"]) {
    const link = join(dir, name);
    if (!existsSync(link)) symlinkSync(join(vendor(), "bin/codex"), link);
  }
  return dir;
}

/** Plan names and balances are the account's; the shape stays. */
function scrubLimits(limits: unknown): unknown {
  if (limits === null || typeof limits !== "object") return limits;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(limits as Record<string, unknown>)) {
    if (k === "plan_type") out[k] = "<plan>";
    else if (k === "credits" && v && typeof v === "object")
      out[k] = Object.fromEntries(Object.entries(v).map(([ck, cv]) => [ck, typeof cv === "number" || typeof cv === "string" ? (ck === "has_credits" || ck === "unlimited" ? cv : "<balance>") : cv]));
    else out[k] = v;
  }
  return out;
}

/** Only the current status and its footer count. The transcript can mention Plan mode too. */
function planSettings(r: Run) {
  const { observed } = parseScreen(r.p().emulator.snapshot());
  return observed?.settings?.collaboration === "plan" ? observed : undefined;
}

const MODEL = "gpt-6-luna";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export default function record(kit: RecordKit): RecordProfile {
  const transform = kit.jsonLines((r) => {
    const payload = r.payload as Record<string, unknown> | undefined;
    if (!payload) return undefined;
    if (r.type === "session_meta") {
      const p = { ...payload };
      if (p.base_instructions !== undefined) p.base_instructions = kit.omitLong(p.base_instructions, 200);
      for (const key of ["creator_user_id", "creator_account_id"]) if (key in p) p[key] = "<account>";
      return { ...r, payload: p };
    }
    if (r.type === "response_item" && (payload.type === "additional_tools" || (payload.type === "message" && payload.role === "developer"))) return { ...r, payload: kit.omitLong(payload, 200, 1500) };
    // Looking up a tool in ALL_TOOLS can copy its full definition into an exec result, even a truncated one.
    if (r.type === "response_item" && payload.type === "custom_tool_call_output" && Array.isArray(payload.output)) {
      const output = payload.output.map((part) => (typeof part?.text === "string" && /\{"name":"[\w-]+","description":"/.test(part.text) ? { ...part, text: kit.omitLong(part.text, 200) } : part));
      return { ...r, payload: { ...payload, output } };
    }
    // Codex's own instructions (collaboration modes), tool definitions and skills; tool descriptions are short but its own words too.
    if (r.type === "world_state") {
      const p = kit.omitLong(payload, 300) as { state?: { tools?: Record<string, unknown> } };
      if (p.state?.tools) p.state.tools = Object.fromEntries(Object.entries(p.state.tools).map(([name, text]) => [name, kit.omitLong(text, 1)]));
      return { ...r, payload: p };
    }
    if (r.type === "turn_context" || (r.type === "event_msg" && payload.type === "thread_settings_applied")) return { ...r, payload: kit.omitLong(payload, 300) };
    if (r.type === "compacted" && Array.isArray(payload.replacement_history)) {
      const history = (payload.replacement_history as { type?: string; role?: string; tools?: unknown }[]).map((item) =>
        item.tools !== undefined || item.type === "additional_tools" || item.role === "developer" ? kit.omitLong(item, 200, 1500) : item,
      );
      return { ...r, payload: { ...payload, replacement_history: history } };
    }
    if (r.type === "event_msg" && payload.type === "token_count" && payload.rate_limits) return { ...r, payload: { ...payload, rate_limits: scrubLimits(payload.rate_limits) } };
    return undefined;
  });

  /** /plan may first ask for the model of plan mode, then for its reasoning level. */
  const planPickers = async (r: Run) => {
    for (let i = 0; i < 3; i++) {
      // The status line says "Plan mode"; the command menu's "Plan mode" is not it.
      await r.rec.until("plan mode or a picker", () => !!planSettings(r) || /Select Reasoning Level|Select Model and Effort/i.test(r.screen()), 15_000).catch(() => undefined);
      if (/Select Model and Effort/i.test(r.screen())) {
        await r.snap("plan-model-picker");
        r.note("codex: /plan asked for the model of plan mode; Enter kept the current one");
        r.keys("enter");
        await r.waitScreenGone(/Select Model and Effort/i, 10_000);
      } else if (/Select Reasoning Level/i.test(r.screen())) {
        await r.snap("plan-reasoning-picker");
        const key = pickerOf(r.p().emulator.snapshot())?.sessionKey;
        if (!key) throw new Error("no session-only key for the plan reasoning level");
        r.note(`codex: /plan offered ${key} to keep the reasoning level for this session`);
        r.keys(key);
        await r.waitScreenGone(/Select Reasoning Level/i, 10_000);
      } else break;
    }
  };

  /** A plan turn; the menu comes only when the model ends with a proposed plan, which the cheap model does now and then. */
  const planTurn = async (r: Run, ask: string) => {
    const end = await r.turn(ask, { blocked: true });
    await r.quiet();
    await r.snap("plan-written");
    r.note(`codex: plan turn ended with OSC ${end}`);
    return /Implement this plan\?/.test(r.screen());
  };

  const profile: RecordProfile = {
    scenarios: [
      ...backgroundScenarios(kit.background),
      {
        name: "apply-patch",
        description: "A multi-file patch, including a rename, followed by a separate attempt to delete a non-UTF-8 file.",
        async run(r) {
          const sample = (name: string) => join(r.ws.cwd, "sample", name);
          mkdirSync(join(r.ws.cwd, "sample"));
          writeFileSync(sample("edit.txt"), "first\nbefore\nlast\n");
          writeFileSync(sample("old name.txt"), "old\n");
          writeFileSync(sample("remove.txt"), "obsolete\n");
          writeFileSync(sample("opaque.bin"), new Uint8Array([0xff, 0, 0x80]));
          await r.launch({ mode: "new" }, {}, { ...r.options.launch, extra: ["-c", "sandbox_workspace_write.exclude_slash_tmp=true"] });
          await r.ready();
          await r.agent.dialect.afterStart?.(r);
          await r.snap("ready");
          const patch = `*** Begin Patch
*** Update File: sample/edit.txt
@@
 first
-before
+after
 last
*** Update File: sample/old name.txt
*** Move to: sample/new name.txt
@@
-old
+new
*** Add File: sample/new.txt
+alpha
+beta
*** Delete File: sample/remove.txt
*** End Patch`;
          await r.clientAsk(`Use the apply_patch tool exactly once with the following patch. No other tools. Reply briefly.\n${patch}`, "patched");
          if (
            readFileSync(sample("edit.txt"), "utf8") !== "first\nafter\nlast\n" ||
            readFileSync(sample("new.txt"), "utf8") !== "alpha\nbeta\n" ||
            readFileSync(sample("new name.txt"), "utf8") !== "new\n" ||
            existsSync(sample("old name.txt")) ||
            existsSync(sample("remove.txt"))
          )
            throw new Error("The multi-file patch did not apply");
          await r.clientAsk("Now try exactly once to delete sample/opaque.bin using apply_patch only (Delete File). No other tools. If it fails, do not retry. Reply briefly.", "binary");
          await r.exit();
        },
      },
      {
        name: "queue-returned",
        description:
          "Six inputs queued through the client while a turn runs, a draft that leaves no room for all of them, then an interrupt at the terminal: Codex puts the queue back into the composer and Enter sends it as one message.",
        async run(r) {
          await r.launch({ mode: "new" });
          await r.ready();
          await r.agent.dialect.afterStart?.(r);
          const mark = r.oscMark();
          const started = r.hookMark();
          // A quiet turn: the bridge sees the screen once it settles.
          await r.submit("Run the shell command `sleep 60`, then reply with the word FIRST.");
          await r.toolRunning(mark, started);
          await r.rec.until("the bridge to see the agent work", () => r.rec.engine.session(r.main)?.state.activity === "working", 30_000);
          const words = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX"];
          for (const word of words)
            await r.client("session/prompt", {
              session: r.main,
              input_id: `queued-${word.toLowerCase()}`,
              parts: [{ type: "text", text: `Say the word ${word}.\nUse capital letters.\nAdd nothing.` }],
              when_busy: "queue",
              ext: { _test: { from: word } },
            });
          await r.waitScreen(/Say the word SIX/, 20_000);
          await r.snap("queued");
          for (let line = 1; line <= 24; line++) {
            r.type(`draft line ${line}`);
            r.keys("ctrl+j");
          }
          await r.waitScreen(/draft line 24/, 10_000);
          await r.p().emulator.drained();
          await r.snap("clipped");
          r.keys("ctrl+c");
          await r.waitScreenGone(/draft line/, 10_000);
          await r.waitScreen(/Say the word SIX/, 10_000);
          await r.snap("drawn-again");
          r.keys("escape");
          await r.waitScreen(/[›»] Say the word ONE/, 20_000);
          await r.p().emulator.drained();
          await r.snap("returned");
          const sent = r.oscMark();
          const hooks = r.hookMark();
          r.keys("enter");
          await r.turnDone(sent, hooks);
          await r.quiet();
          await r.snap("answered");
          await r.exit();
        },
      },
      {
        name: "queue-recalled",
        description:
          "A long message with a picture, queued through the client while a turn runs, then cancelled: Codex takes it back into the composer, which has room only for its end, and the composer is cleared.",
        async run(r) {
          await r.launch({ mode: "new" });
          await r.ready();
          await r.agent.dialect.afterStart?.(r);
          const mark = r.oscMark();
          const started = r.hookMark();
          await r.submit("Run the shell command `sleep 45`, then reply with the word FIRST.");
          await r.toolRunning(mark, started);
          await r.rec.until("the bridge to see the agent work", () => r.rec.engine.session(r.main)?.state.activity === "working", 30_000);
          const ref = "pixel-1";
          const upload = join(r.ws.parent, "pixel.png");
          writeFileSync(upload, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC", "base64"));
          r.uploads.set(ref, upload);
          const lines = Array.from({ length: 48 }, (_, i) => `${i + 1}. Keep rule ${i + 1} of /srv/plans/a-long-name-for-a-plan.md in mind.`);
          const send = (input_id: string, parts: unknown[]) => r.client("session/prompt", { session: r.main, input_id, parts, when_busy: "queue" });
          await send("queued-first", [{ type: "text", text: "Say the word TWO." }]);
          await send("queued-long", [
            { type: "text", text: lines.join("\n") },
            { type: "image", ref, mime: "image/png", name: "pixel.png" },
            { type: "text", text: "End of the rules." },
          ]);
          await r.waitScreen(/Keep rule 1 of/, 20_000);
          const phone = await r.phone();
          await r.rec.until("the long message in Codex's queue", () => phone.engine.session(r.main)?.inputs.some((i) => i.id === "queued-long" && i.native && i.state === "queued") ?? false, 20_000);
          await r.snap("queued");
          await r.client("input/cancel", { session: r.main, input_id: "queued-long" });
          await r.waitScreenGone(/Keep rule/, 10_000);
          await r.p().emulator.drained();
          await r.snap("recalled");
          await r.waitScreen(/• TWO/, 120_000);
          await r.quiet();
          await r.snap("answered");
          await r.exit();
        },
      },
    ],
    adapter: codex,
    short: "codex",
    program: () => join(vendor(), "bin/codex"),
    model: () => ({ args: ["-m", MODEL, "-c", "model_reasoning_effort=low", "-c", "plan_mode_reasoning_effort=low"], label: `${MODEL} low` }),
    setup(lab, endpoint) {
      const home = join(lab.home, ".codex");
      const auth = join(home, "auth.json");
      kit.copySecret(join(kit.realHome(), ".codex/auth.json"), auth);
      if (!existsSync(join(home, "config.toml"))) kit.put(join(home, "config.toml"), "check_for_update_on_startup = false\n\n[tui]\nnotifications = false\n");
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, expanded when the hook command runs
      const endpointFile = "${CODEX_HOME:-$HOME/.codex}/abp-hook-endpoint";
      const hooks = Object.fromEntries(
        HOOKS.map((event) => [event, [{ hooks: [{ type: "command", command: forwardCommand({ agent: "codex", endpointFile, timeoutS: 5, decides: false }), timeout: 5 }] }]]),
      );
      kit.put(join(home, "hooks.json"), `${JSON.stringify({ hooks }, null, 2)}\n`);
      kit.put(join(home, "abp-hook-endpoint"), `${endpoint.url}\n${endpoint.token}\n`, 0o600);
      return [auth];
    },
    prepare(lab, ws, trusted) {
      // Every Codex session of the home shares one date directory, which the bridge lists while it follows a session:
      // earlier scenarios' record files go, so a recording lists only its own.
      rmSync(join(lab.home, ".codex", "sessions"), { recursive: true, force: true });
      const path = join(lab.home, ".codex", "config.toml");
      // Codex names the workspace by its resolved path (`/private/tmp/...` on macOS).
      const cwd = realpathSync(ws.cwd);
      const paths = cwd === ws.cwd ? [ws.cwd] : [ws.cwd, cwd];
      let text = readFileSync(path, "utf8");
      if (!trusted) {
        // An earlier recording's answer to the trust dialog is forgotten.
        for (const p of paths) text = text.replace(new RegExp(`\\n*\\[projects\\."${escapeRegExp(p)}"\\]\\n[^[]*`, "g"), "\n");
        kit.put(path, text);
        return;
      }
      for (const p of paths) if (!text.includes(`[projects."${p}"]`)) text = `${text.replace(/\n*$/, "\n")}\n[projects."${p}"]\ntrust_level = "trusted"\n`;
      kit.put(path, text);
    },
    // On Linux Codex refuses to create its helper aliases (the sandbox helper, apply_patch) under /tmp, where the lab is: the lab's own bin directory has them.
    env: (lab, _secretEnv, o) => ({ CODEX_HOME: join(lab.home, ".codex"), PATH: `${helpers(lab)}:${join(vendor(), "codex-path")}:/usr/local/bin:/usr/bin:/bin`, ...o.env }),
    motion: "tui.animations=false",
    facts: (lab) => ({ codex_home: join(lab.home, ".codex") }),
    // With `on-request` the model decides when to ask (0.167 no longer accepts `untrusted`); in a read-only sandbox a write needs escalation, which permission prompts ask for.
    // macOS rejects a second sandbox-exec. Only delegate confinement when the recorder supplies the strict lab sandbox.
    macosLabOnly: true,
    args: (_ws, o, sandbox) => [
      ...(o.permissions === "ask" ? ["-a", "on-request", "-s", "read-only"] : ["-a", "never", "-s", sandbox?.labOnly ? "danger-full-access" : "workspace-write"]),
      ...(o.motion === "default" ? [] : ["-c", "tui.animations=false"]),
      ...(o.extra ?? []),
    ],
    flagKey: (flag, value) => (flag === "-c" ? `-c ${value?.split("=")[0]}` : flag === "-m" ? "--model" : flag),
    hookEvents: HOOKS,
    transform,
    // The account's id (also its workspace id), which /status shows.
    scrub() {
      try {
        const auth = JSON.parse(readFileSync(join(kit.realHome(), ".codex/auth.json"), "utf8")) as { tokens?: { account_id?: string } };
        return auth.tokens?.account_id ? [{ from: auth.tokens.account_id, to: "00000000-0000-0000-0000-00000000a11d" }] : [];
      } catch {
        return [];
      }
    },
    patterns: [
      { pattern: /\((Free|Plus|Pro|Team|Business|Enterprise|Edu)( \d+)?\)/g, to: "(<plan>)" },
      { pattern: /Credits:(\s+)\d[\d,]*( credits)?/g, to: "Credits:$1<balance>$2" },
    ],
    // The hooks are global already (in the isolated CODEX_HOME); a plain launch has no ABP session id.
    configFiles: (lab) => [join(lab.home, ".codex", "config.toml")],
    configNoise: /^\[(projects|hooks\.state)|trust_level|trusted_hash/,
    commandFile: (lab, _ws, name) => join(lab.home, ".codex", "prompts", `${name}.md`),
    ready: (screen) => /^› /m.test(screen) && !/Press enter to confirm|enter confirm|enter select|esc back|Would you like to run|need review|Do you trust/.test(screen),
    nativeId: (payload) => (typeof payload.session_id === "string" ? payload.session_id : undefined),
    mcp: (_r, server) => ["-c", `mcp_servers.form.command=${JSON.stringify(server.command)}`, "-c", `mcp_servers.form.args=${JSON.stringify(server.args)}`],
    async exit(r, s) {
      // Codex shuts down for a few seconds after Ctrl-C (it runs its SessionEnd hooks); a second Ctrl-C only if it did not start to.
      const p = r.p(s);
      // A Stop hook may arrive just before the terminal goes idle. Ctrl-C still interrupts in that interval.
      if (p.state === "working") await r.ready(5000, s).catch(() => undefined);
      r.keysTo(s, "ctrl+c");
      await r.exited(15_000, s).catch(() => {
        if (p.alive) r.keysTo(s, "ctrl+c");
      });
      await r.exited(20_000, s);
    },
    async warmup(r) {
      // Codex runs hooks only after they were trusted once: answer the review dialog the way a user would.
      await r.launch();
      await r.rec.until("the hooks review or the input box", () => /Hooks need review/.test(r.screen()) || (profile.ready(r.screen()) && r.proc.state === "idle"), 60_000);
      if (/Hooks need review/.test(r.screen())) {
        // A number moves the selection (pressed again until the dialog takes keys); Enter confirms.
        await r.choose(/^Trust all and continue/);
        await r.waitScreen(/› 2\. Trust all/, 10_000);
        r.keys("enter");
        await r.waitScreenGone(/Hooks need review/, 10_000);
      }
      await r.ready();
      await r.exit();
    },
    hide: {
      dirs: [
        ".codex",
        ".agents",
        "/tmp/.codex",
        "/tmp/.agents",
        // What the macOS build keeps outside the isolated home.
        "Library/Application Support/Codex",
        "Library/Application Support/OpenAI",
        "Library/Application Support/com.openai.codex",
        "Library/Caches/Codex",
        "Library/Caches/com.openai.codex",
        "Library/Logs/com.openai.codex",
      ],
      files: [
        "AGENTS.md",
        "/tmp/AGENTS.md",
        "Library/Preferences/com.openai.codex.plist",
        "Library/Preferences/com.openai.sky.CUAService.plist",
        "Library/Preferences/com.openai.sky.CUAService.cli.plist",
      ],
    },
    instructions: [".codex/AGENTS.md"],
    dialect: {
      hooks: { prompt: ["UserPromptSubmit"], stop: "Stop", tool: "PreToolUse", compacted: "PostCompact" },
      // The input box takes text before the session's settings arrive (until then the status line names no effort, then
      // "default"); a mode chosen before that is lost when they arrive.
      async afterStart(r) {
        await r.rec.until("Codex's session settings", () => !!parseScreen(r.p().emulator.snapshot()).observed?.effort, 20_000).catch(() => r.note("codex: the status line shows no effort"));
      },
      async allow(r) {
        r.keys("y");
      },
      // Esc denies and interrupts the turn.
      async deny(r) {
        r.keys("escape");
      },
      writePrompt: (base) => `${base} (the sandbox is read-only: request escalated permissions for it).`,
      steerKey: "enter",
      // Enter would steer.
      queueKey: "tab",
      words: {
        question: "request_user_input tool",
        todo: "update_plan tool",
        subagent:
          "Use spawn_agent to delegate to one subagent named echo_child. Ask the child to run the shell command `echo from-subagent` and report its output. Do not run the command yourself. Wait for the child with wait_agent and reply with its output only.",
        background: "as a background terminal",
      },
      // Questions exist only in plan mode; one choice each, several questions at once.
      question: {
        planMode: true,
        several: true,
        async atTerminal(r) {
          const end = await r.turn("Use request_user_input_async directly to ask me which color I prefer, Red or Blue. No other tools. End your turn after asking.", { blocked: true });
          if (end === "blocked") throw new Error("expected an asynchronous question");
          await kit.background.observed(r, /"name":"request_user_input_async"/);
          await r.quiet();
          await r.snap("asked");
          await r.ask("Blue", "answered");
          r.note("request_user_input_async accepted the question. The answer was typed as an ordinary prompt.");

          const picker = await r.turn("Use exec to call tools.message_user__request_user_input to ask me which pet I prefer, Cat or Dog. Wait for the answer and reply with it only.", {
            blocked: true,
          });
          if (picker !== "blocked") throw new Error("expected a numbered question");
          await r.waitScreen(/Question 1\/1.*unanswered/i);
          await r.quiet();
          await r.snap("question");
          const mark = r.oscMark();
          await r.choose(/^Dog\b/);
          await r.waitScreenGone(/Question 1\/1.*unanswered/i);
          await r.afterAnswer(mark, "picked");
          r.note("message_user showed a numbered question. Pressing the number next to Dog submitted the answer.");
        },
      },
      dialogShown: (screen) => /^\s*[❯›>]?\s*\d+\.\s+\S/m.test(screen) || /\(y\)|Press enter|enter Confirm|Enter to/i.test(screen),
      async planMode(r) {
        // Both plan workspaces already contain "/plan" in the path on the status line.
        // Wait for the actual command row before pressing Enter, even during a startup redraw.
        r.type("/plan");
        await r.waitScreen(/^› \/plan +switch to Plan mode\s*$/m, 10_000);
        r.keys("enter");
        await planPickers(r);
        await r.ready();
        // Plan mode holds once the screen has settled with it.
        await r.quiet(1000, 10_000).catch(() => undefined);
        const settings = planSettings(r);
        if (settings?.model !== MODEL || settings.effort !== "low") {
          await r.snap("unexpected-plan-mode");
          throw new Error(`expected ${MODEL} low in Plan mode before prompting`);
        }
      },
      async planApproval(r, ask) {
        if (!(await planTurn(r, ask))) return r.note("codex: no approval menu appeared at the end of the plan");
        // A number moves the selection; Enter confirms.
        const mark = r.oscMark();
        await r.choose(/^Yes, implement this plan/);
        if (/Implement this plan\?/.test(r.screen())) r.keys("enter");
        r.note("codex: the plan ends with a menu (implement / clear context and implement / stay in plan mode); chose implement");
        await r.afterAnswer(mark, "implemented");
      },
      async planFeedback(r, ask) {
        if (await planTurn(r, ask)) {
          // "No, stay in Plan mode" keeps planning; the feedback is the next message.
          await r.choose(/^No, stay in Plan mode/);
          if (/Implement this plan\?/.test(r.screen())) r.keys("enter");
          await r.quiet(800, 10_000).catch(() => undefined);
          await r.snap("stayed");
          r.note("codex: option 3 of the plan menu (stay in plan mode), then the feedback as a message");
          await r.ask("Use the word revised instead of planned in the plan.", "after-feedback");
        } else r.note("codex: no plan menu appeared");
        await r.ready(240_000).catch(() => r.keys("escape"));
      },
      // The rewind view browses the transcript with the last prompt selected.
      rewind: { view: /Browsing transcript/ },
      // The first Enter may only take the completion into the input box; a second one runs it.
      stillTyped: (screen, command) => new RegExp(`^› ${escapeRegExp(command)}\\s*$`, "m").test(screen),
      clearInput: ["ctrl+u"],
      exitCommand: "/quit",
      localCommand: "/status",
      async trust(r) {
        r.keys("enter");
      },
      async setMode(r) {
        await r.slash("/permissions");
        await r.quiet(800);
        await r.snap("picker");
        await r.choose(/Read Only|Read-only/i).catch(() => r.keys("enter"));
        await r.quiet(800);
      },
      otherMode: "read-only",
      modelPicker: "/model",
      otherModel: "gpt-6.1-sol",
      effort: { command: "/model" },
      fork: "launch",
      async review(r) {
        if (!/Select a review preset/.test(r.screen())) return;
        // Codex asks what to review: the uncommitted changes (a number moves the selection, Enter confirms).
        await r.choose(/Review uncommitted changes/);
        r.keys("enter");
        await r.quiet(1000, 20_000).catch(() => undefined);
        await r.snap("review-started");
      },
      form: { next: "tab" },
      // Cancel an editable form. A yes/no prompt can be answered directly.
      async answerForm(r) {
        await r.snap("form-shown");
        if (/Field 1\/2/.test(r.screen())) {
          r.keys("escape");
          await r.waitScreenGone(/Field [12]\/2/);
          r.note("The MCP request shows editable fields. Cancelled the form at the terminal.");
          return;
        }
        r.keys("y");
        r.note("codex: the MCP request shows no fields; answered yes (y) at the terminal");
      },
      // The MCP tool call is approved first: by a client where the session offers it (allow once, keys on the dialog).
      async approveTool(r) {
        if (!/MCP server to run tool|\(y\)/.test(r.screen())) return false;
        await r.snap("tool-approval");
        if (/Field 1\/1/.test(r.screen())) {
          if (!/› 1\. Allow +Run the tool and continue/.test(r.screen())) throw new Error("unexpected tool menu");
          r.keys("enter");
          await r.waitScreenGone(/MCP server to run tool/);
          await r.snap("approved");
          r.note("Approved the displayed one-time option at the terminal.");
          return true;
        }
        if (r.offers("interaction.permission@1")) {
          const asked = await r.interaction("permission", 30_000);
          const current = r.current(asked.id) ?? asked;
          const option = current.options.find((o) => o.kind === "allow_once");
          await r.client("interaction/respond", { session: r.main, interaction: current.id, occurrence: current.occurrence, option: option?.id });
          r.note(`codex: the MCP tool call was allowed once by a client (${option?.label})`);
          return true;
        }
        r.keys("y");
        r.note("codex: the MCP tool call was approved at the terminal (y)");
        return true;
      },
      skip: {
        "permission-hold-expire": "❌ its PermissionRequest hook runs before the dialog; holding it would hide the dialog",
        "usage-limit": "⚠️ cannot be reached on demand without spending the account's quota",
        "permission-edit": "❌ no way to change the arguments",
        "permission-release": "— does not apply",
        "prompt-suggestion": "❌ no prompt suggestions",
        goal: "❌ Codex 0.179 and 0.180 disable goals in new chats; /goal selects a model for persistent mode",
      },
      // Codex refuses an MCP tool call under `never` ("requires approval"): it asks, and the call is allowed at the terminal.
      permissions: { "mcp-form": "ask" },
    },
  };
  return profile;
}
