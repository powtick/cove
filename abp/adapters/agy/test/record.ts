/**
 * What the recorder (`bun run record agy`, tools/dev/src/record) knows about
 * agy: its isolated home with the adapter's hooks installed, its first-run
 * onboarding, its launch settings per scenario, and how the standard
 * scenarios talk to it (it starts in auto mode, steers with Alt+M, reviews
 * plans in a panel, forks with /fork).
 *
 * Only types come from the recorder; its helpers arrive in the kit.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import type { AgentLab, RecordKit, RecordProfile, Run, ScrubRule } from "../../../tools/dev/src/record/profile.js";
import agy from "../src/index.js";
import { backgroundScenarios } from "./background-record.js";

/** The workspace as given and as resolved: agy compares the resolved path (`/private/tmp/...` on macOS). */
function workspacesOf(ws: { readonly cwd: string }): string[] {
  const resolved = realpathSync(ws.cwd);
  return resolved === ws.cwd ? [ws.cwd] : [ws.cwd, resolved];
}

/** Path syntax of a lab string: POSIX paths stay `/` on any host (recordings run on Linux or macOS). */
function pathOps(lab: string): Pick<typeof posix, "basename" | "dirname" | "join" | "relative" | "resolve"> {
  return lab.startsWith("/") ? posix : { basename, dirname, join, relative, resolve };
}

/** Animated links may draw the temporary directory, the lab name and the workspace in separate frames. */
function linkRules({ lab, short }: AgentLab): ScrubRule[] {
  const path = pathOps(lab);
  const paths = new Set([path.resolve(lab)]);
  if (existsSync(lab)) paths.add(realpathSync(lab));
  const rules: ScrubRule[] = [];
  const tails = new Set<string>();
  for (const item of paths) {
    const parent = path.dirname(item);
    tails.add(path.join(path.basename(path.dirname(parent)), path.basename(parent), path.basename(item)));
    for (const prefix of [parent, path.dirname(parent)]) {
      if (prefix === "/") continue;
      const dir = path.dirname(prefix);
      const name = path.basename(prefix);
      const rest = path.relative(prefix, item);
      rules.push({ from: `://${prefix}/`, to: ":///path/to/" }, { from: `${rest}/${short}/`, to: `lab/${short}/` });
      // A redraw ends at a line break and resumes after cursor forward/back or a wrapped line.
      for (const end of ["\n", "\r\n"]) {
        if (dir !== "/") {
          rules.push({ from: `://${dir}${end}`, to: `:///path${end}` }, { from: `://${dir}/${end}`, to: `:///path/${end}` });
        }
        rules.push({ from: `C/${name}/${end}`, to: `C/to/${end}` });
      }
      // Match each half at its directory and redraw boundaries. Child views add a color and reset per update.
      for (let i = 0; i < rest.length; i++) {
        for (const end of ["\n", "\r\n", "\x1b[m"]) {
          const left = `${rest.slice(0, i)}${end}`;
          rules.push({ from: `C${name}/${left}`, to: `Cto/${end}` }, { from: `://${prefix}/${left}`, to: `:///path/to/${end}` });
          if (i > 0) rules.push({ from: `/${name}/${left}`, to: `/to/${end}` });
        }
        for (const move of ["C", "D", "\r\n  ", "\x1b[94m"]) rules.push({ from: `${move}${rest.slice(i)}/${short}`, to: `${move}lab/${short}` });
      }
    }
  }
  for (const tail of tails) rules.push(...linkRedraws(tail, short, path));
  return rules;
}

/** One agy link update can contain just the middle of a long directory, with a two-space indent if it wraps. */
function linkRedraws(lab: string, short: string, path: ReturnType<typeof pathOps> = pathOps(lab)): ScrubRule[] {
  const rules: ScrubRule[] = [];
  // The file-edit, plan and rewind recordings stream Markdown in twelve-column updates.
  // A cursor move or erase-to-end can clip a redraw. Avoid matching short pieces of ordinary text.
  const width = 12;
  const minFragment = 4;
  const link = path.join(lab, short);
  for (let i = 0; i + minFragment <= link.length; i++) {
    const chunk = link.slice(i, i + width);
    for (let n = minFragment; n <= chunk.length; n++) {
      const part = chunk.slice(0, n);
      for (const end of ["\n", "\r\n"]) rules.push({ from: `C${part}${end}`, to: `Clab${end}` });
      rules.push({ from: `\r\n  ${part}\x1b[K`, to: "\r\n  lab\x1b[K" });
      // The child view can reset the link color before it draws the agent name.
      if (part.endsWith("/")) rules.push({ from: `\x1b[94m${part}\x1b[m`, to: "\x1b[94mlab/\x1b[m" });
    }
    if (chunk.length < width) continue;
    for (let j = 1; j < width; j++) rules.push({ from: `${chunk.slice(0, j)}\r\n  ${chunk.slice(j)}`, to: "lab\r\n  dir" });
  }
  for (const name of [path.basename(path.dirname(lab)), path.basename(lab)]) {
    for (let i = 0; i <= name.length - minFragment; i++) rules.push({ from: `C${name.slice(i)}/`, to: "Clab/" });
  }
  return rules;
}

/** The macOS login keychain item agy's sign-in is kept in: go-keyring's service and account names. */
const KEYCHAIN_ITEM = { service: "gemini", account: "antigravity" } as const;
const TOKEN_FILE = "antigravity-oauth-token";
const TOKEN_FILES = [`${TOKEN_FILE}-unified`, TOKEN_FILE];

/** A go-keyring value with its binary prefixes decoded (`go-keyring-base64:` and `go-keyring-encoded:`). */
export function decodeKeyringValue(value: string): string {
  if (value.startsWith("go-keyring-base64:")) {
    const binary = atob(value.slice("go-keyring-base64:".length));
    return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  }
  if (value.startsWith("go-keyring-encoded:")) return decodeURIComponent(value.slice("go-keyring-encoded:".length));
  return value;
}

/** The status line (the last line drawn) and the mode it names. */
const statusLine = (r: Run) =>
  r
    .screen()
    .split("\n")
    .filter((l) => l.trim() !== "")
    .at(-1) ?? "";
const shownMode = (r: Run) => /(auto|plan|accept-edits) · \S+/.exec(statusLine(r))?.[1];

/** agy turns auto mode on a few seconds after start, after its login refresh: a mode chosen before that is undone. */
async function settled(r: Run): Promise<void> {
  // The status line names the model once it is drawn.
  await r.rec.until("agy's status line", () => /Gemini|Claude|GPT/.test(statusLine(r)), 20_000);
  await r.rec.until("agy to settle on its mode", () => shownMode(r) !== undefined, 15_000).catch(() => r.note("agy showed no mode after 15 s"));
}

/**
 * agy starts in auto mode, which runs safe commands without asking, and has
 * no flag for its default mode: Shift+Tab cycles auto → plan → default →
 * accept-edits; the default mode shows no mode name in the status line.
 */
async function defaultMode(r: Run): Promise<void> {
  const mode = () => shownMode(r);
  await settled(r);
  for (let i = 0; i < 4 && mode() !== undefined; i++) {
    const before = mode();
    r.keys("shift+tab");
    await r.rec.until("the mode to change", () => mode() !== before, 5000).catch(() => undefined);
  }
  if (mode() !== undefined) throw new Error(`agy did not reach its default mode (${mode()})`);
  r.note("agy: switched to its default mode with Shift+Tab (it turns auto mode on a few seconds after start)");
}

/** A plan turn, then the review panel (/artifact) open. */
async function reviewPanel(r: Run, ask: string): Promise<boolean> {
  const end = await r.turn(ask, { blocked: true });
  await r.quiet();
  await r.snap("plan-written");
  r.note(`agy: plan turn ended with OSC ${end}`);
  if (end !== "blocked" && !/artifact/i.test(r.screen())) return false;
  // The review panel opens with /artifact (or Ctrl-R).
  await r.slash("/artifact");
  await r.waitScreen(/Action required/, 20_000);
  await r.quiet(500, 10_000).catch(() => undefined);
  await r.snap("review-panel");
  return true;
}

export default function record(kit: RecordKit): RecordProfile {
  const cliDir = (home: string) => join(home, ".gemini/antigravity-cli");
  const settingsPath = (home: string) => join(cliDir(home), "settings.json");
  const hooks = agy.forms.terminal!.sources.hooks!;
  /** The keychain value once read: `null` not read yet, `undefined` no item, a string the decoded sign-in. */
  let keychainSignIn: string | undefined | null = null;
  /** Keep the lab's refreshed copies between scenarios. */
  let tokenCopies: string[] | undefined;

  /**
   * agy's sign-in from the macOS login keychain, read once and never written back. go-keyring (which agy uses) stores it
   * through `/usr/bin/security`; the same command reads it here, so its access control already allows it.
   */
  function keychainToken(): string | undefined {
    if (keychainSignIn !== null) return keychainSignIn;
    const run = Bun.spawnSync(["/usr/bin/security", "find-generic-password", "-s", KEYCHAIN_ITEM.service, "-a", KEYCHAIN_ITEM.account, "-w"], {
      stdout: "pipe",
      stderr: "pipe",
      // A locked keychain or an authorization dialog must not hold the recorder.
      timeout: 10_000,
    });
    if (run.exitCode === 44) {
      keychainSignIn = undefined;
      return undefined;
    }
    if (run.exitCode !== 0) {
      const detail = run.stderr.toString().trim() || (run.exitCode === null ? "timed out" : `exit ${run.exitCode}`);
      throw new Error(`reading agy's keychain item (${KEYCHAIN_ITEM.service}/${KEYCHAIN_ITEM.account}) failed: ${detail.slice(0, 200)}`);
    }
    const value = decodeKeyringValue(run.stdout.toString().replace(/\r?\n$/, ""));
    keychainSignIn = value === "" ? undefined : value;
    return keychainSignIn;
  }

  const profile: RecordProfile = {
    scenarios: [
      ...backgroundScenarios(kit.background),
      {
        name: "create-session",
        description: "The bridge waits for the composer and verifies the first pasted prompt before submitting it once.",
        config: ({ agent, version }) => ({ lifecycle: { agents: [{ id: agent, version }] }, startup_timeout_ms: 10_000 }),
        async run(r) {
          const phone = await r.rec.connect("phone");
          const mark = r.hookMark();
          const text = "Reply with exactly one word: created";
          const created = await phone.call(
            "session/create",
            {
              agent: agy.id,
              idempotency_key: "create-1",
              first_input: { input_id: "first-1", parts: [{ type: "text", text }] },
            },
            60_000,
          );
          if (!created.ok) throw new Error("session/create failed");
          await r.rec.until("the launched agent", () => r.main !== "" && r.rec.processes.has(r.main), 30_000);
          await r.ready();
          await r.snap("ready");
          // Only the bridge may send this input. A local fallback would hide a lost first prompt.
          const prompt = await r.waitHook("PreInvocation", mark, 20_000);
          if (prompt.lastUserInput !== text) throw new Error("the first prompt did not reach agy intact");
          await r.waitHook("Stop", mark);
          await r.exit();
        },
      },
      {
        name: "sign-in-required",
        description: "The agent stops at the login selector in an isolated home without credentials. No prompt is sent.",
        permissions: "ask",
        async run(r) {
          // A separate home leaves the lab's signed-in sessions untouched.
          const home = join(r.ws.parent, "signed-out");
          kit.put(settingsPath(home), JSON.stringify({ colorScheme: "terminal" }));
          await r.launch({ mode: "new" }, { installed_hooks: [] }, { ...r.options.launch, env: { HOME: home } });
          await r.rec.until("the login selector", () => r.p().oscSeen.at(-1)?.kind === "auth" && /Select login method:[\s\S]*enter [Ss]elect/.test(r.screen()));
          await r.quiet();
          await r.snap("sign-in");
          r.p().kill();
          await r.p().exited;
        },
      },
    ],
    adapter: agy,
    short: "agy",
    // agy updates itself: a copy of the binary pinned for a recording run is named by ABP_RECORD_AGY (inside the lab, so the sandbox sees it).
    // The macOS install runs the binary under `libexec` from a launch script; Linux links it in `bin` directly.
    program: () => {
      if (process.env.ABP_RECORD_AGY !== undefined) return process.env.ABP_RECORD_AGY;
      const installed = join(kit.realHome(), ".local/libexec/antigravity-cli/agy");
      return existsSync(installed) ? installed : realpathSync(join(kit.realHome(), ".local/bin/agy"));
    },
    // `--effort` is refused for these model ids (the effort is part of the id: "-low"), and agy then falls back to its default model.
    // gemini-3.8-flash-low left the account's model list during the recording (`agy models` no longer lists any 3.8 Flash model);
    // an unknown --model falls back to the default (Gemini 4 Neon, high), so the recordings use the next model up, gemini-4-neon-low.
    model: () => ({ args: ["--model", "gemini-4-neon-low"], label: "gemini-4-neon-low" }),
    setup(lab, endpoint) {
      if (!existsSync(settingsPath(lab.home))) kit.put(settingsPath(lab.home), `${JSON.stringify({ colorScheme: "terminal", toolPermission: "request-review" }, null, 2)}\n`);
      const target = hooks.targets({ facts: { home: lab.home } })[0]!;
      const existing = existsSync(target.path!) ? readFileSync(target.path!, "utf8") : undefined;
      const plan = hooks.install(existing, endpoint, target);
      if (!plan.ok) throw new Error(plan.error);
      if (plan.value.changed) kit.put(target.path!, plan.value.after);
      kit.put(join(lab.home, ".gemini/config/abp-hook-endpoint"), `${endpoint.url}\n${endpoint.token}\n`, 0o600);
      if (tokenCopies) return tokenCopies;
      const source = cliDir(kit.realHome());
      const name = TOKEN_FILES.find((file) => existsSync(join(source, file)));
      const value = !name && process.platform === "darwin" ? keychainToken() : undefined;
      if (!name && value === undefined) return [];
      // A fresh home reads the original fallback file. During refresh 1.6.7 can switch to the unified
      // filename. Seed both from the same sign-in and register both for cleanup, even after a refresh.
      const copies = TOKEN_FILES.map((file) => join(cliDir(lab.home), file));
      try {
        for (const copy of copies) {
          if (name) kit.copySecret(join(source, name), copy);
          else kit.put(copy, value!, 0o600);
        }
      } catch (error) {
        for (const copy of copies) rmSync(copy, { force: true });
        throw error;
      }
      tokenCopies = copies;
      return copies;
    },
    prepare(lab, ws, trusted) {
      if (trusted) return;
      // An earlier recording's answer to the trust dialog is forgotten.
      const path = settingsPath(lab.home);
      if (!existsSync(path)) return;
      const settings = JSON.parse(readFileSync(path, "utf8")) as { trustedWorkspaces?: string[] };
      const workspaces = workspacesOf(ws);
      if (!settings.trustedWorkspaces?.some((w) => workspaces.includes(w))) return;
      settings.trustedWorkspaces = settings.trustedWorkspaces.filter((w) => !workspaces.includes(w));
      kit.put(path, `${JSON.stringify(settings, null, 2)}\n`);
    },
    env: (_lab, _secretEnv, o) => ({ AGY_CLI_DISABLE_AUTO_UPDATE: "1", ...o.env }),
    facts: () => ({}),
    // agy has no setting for its animations: `motion` changes nothing.
    args: (ws, o) => [
      "--settings",
      JSON.stringify({ toolPermission: o.permissions === "ask" ? "request-review" : "always-proceed", ...(o.trusted === false ? {} : { trustedWorkspaces: workspacesOf(ws) }) }),
      ...(o.extra ?? []),
    ],
    hookEvents: hooks.required.map((h) => h.event),
    transform: (line) => line,
    // The account's plan is shown next to its address in the header.
    scrub: (lab) => [{ from: "Google AI Ultra", to: "<plan>" }, { from: "Google AI Pro", to: "<plan>" }, ...linkRules(lab)],
    configFiles: (lab) => [settingsPath(lab.home)],
    commandFile: (_lab, ws, name) => join(ws.cwd, ".agents", "workflows", `${name}.md`),
    // The input box, and the status line naming the model: agy loads its hooks once it signed in, and a message sent before runs without them.
    ready: (screen) =>
      /^>/m.test(screen) && !/Requesting permission|Do you trust|Allow (access|creation)|Question \d|[Nn]avigate · enter/.test(screen) && / · (low|medium|high|xhigh|max)\s*$/m.test(screen),
    nativeId: (payload) => (typeof payload.conversationId === "string" ? payload.conversationId : undefined),
    mcp(r, server) {
      // agy reads MCP servers from ~/.gemini/config/mcp_config.json, next to its hooks: in the isolated home, for this run only.
      const path = join(r.lab.home, ".gemini", "config", "mcp_config.json");
      const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ mcpServers: { form: { command: server.command, args: server.args } } }, null, 2)}\n`);
      r.onCleanup(() => (before === undefined ? rmSync(path, { force: true }) : writeFileSync(path, before)));
      return [];
    },
    async exit(r, s) {
      await kit.quitWithCtrlC(r, s, /again to (exit|quit)/i);
      // With a plan waiting for its review agy does not leave on Ctrl-C: /quit does.
      await r.exited(5_000, s).catch(() => {
        if (!r.p(s).alive) return;
        r.rec.typeText(s, "/quit", "exit command");
        r.keysTo(s, "enter");
      });
      await r.exited(20_000, s);
    },
    async warmup(r) {
      // First run in a new home: a color scheme, then the terms page with a data-sharing box that is checked by default.
      await r.launch();
      await r.rec.until("onboarding or the input box", () => /Choose your color scheme|Terms of Service/.test(r.screen()) || profile.ready(r.screen()), 60_000);
      if (/Choose your color scheme/.test(r.screen())) {
        r.keys("enter");
        await r.waitScreen(/Terms of Service/, 20_000);
      }
      if (/Terms of Service/.test(r.screen())) {
        // Leave the data-sharing box unchecked, then Done.
        if (/\[x\] Yes, I agree/.test(r.screen())) {
          r.keys("enter");
          await r.waitScreen(/\[ \] Yes, I agree/, 10_000);
        }
        r.keys("down");
        await r.waitScreen(/>\s+Previous/, 10_000);
        r.keys("right");
        await r.waitScreen(/>\s+Done/, 10_000);
        r.keys("enter");
      }
      await r.ready();
      await r.exit();
    },
    hide: { dirs: [".gemini", ".agents", "/tmp/.gemini", "/tmp/.agents", "Library/Application Support/antigravity"], files: ["GEMINI.md"] },
    instructions: [".gemini/AGENTS.md", ".gemini/GEMINI.md"],
    dialect: {
      hooks: { prompt: ["PreInvocation"], stop: "Stop", tool: "PreToolUse" },
      async afterStart(r) {
        if (r.options.launch.permissions === "ask") await defaultMode(r);
      },
      allow: (r) => r.choose(/^(Yes|Run|Allow)\b(?!, and)/i),
      deny: (r) => r.choose(/^(No|Reject|Deny|Cancel)\b/i),
      // Alt+M sends the typed text into the running turn.
      steerKey: "alt+m",
      queueKey: "enter",
      dialogShown: (screen) => /^\s*[❯›>]?\s*\d+\.\s+\S/m.test(screen) || /\(y\)|Press enter|enter Confirm|Enter to/i.test(screen),
      // Several questions at once, and several choices for one (each question on its own page).
      question: { multi: true, several: true },
      words: {
        todo: "update_steps tool",
        question: "ask_question tool",
        subagent: "Start a sub-agent (use your subagent tool) that runs the shell command `echo from-subagent` and reports the output. Then reply with that output only.",
        background: "asynchronously",
      },
      async planMode(r) {
        await settled(r);
        for (let i = 0; i < 4 && shownMode(r) !== "plan"; i++) {
          r.keys("shift+tab");
          await r.quiet(400, 10_000).catch(() => undefined);
        }
      },
      async planApproval(r, ask) {
        if (!(await reviewPanel(r, ask))) return r.note("agy: no plan to approve");
        const mark = r.oscMark();
        r.type("y", "approve in the review panel");
        await r.quiet(800, 10_000).catch(() => undefined);
        await r.snap("panel-approved");
        // Esc closes the panel ("esc Done"); the agent goes on with the approved plan.
        if (/Action required/.test(r.screen())) r.keys("escape");
        await r.afterAnswer(mark, "approved");
      },
      async planFeedback(r, ask) {
        if (await reviewPanel(r, ask)) {
          r.type("n", "reject in the review panel");
          await r.quiet(800, 10_000).catch(() => undefined);
          await r.snap("rejected");
          if (/Action required/.test(r.screen())) r.keys("escape");
          await r.quiet(800, 10_000).catch(() => undefined);
        }
        // The feedback is a new message; the revised plan waits for a review again: it is left there.
        const mark = r.oscMark();
        const hookMark = r.hookMark();
        await r.submit("Use the word revised instead of planned in the plan.");
        await r.turnDone(mark, hookMark, ["done", "idle", "blocked"], 240_000);
        await r.quiet();
        await r.snap("after-feedback");
      },
      rewind: { view: /Rewind/, list: /^Rewind Conversation/ },
      clearInput: Array.from({ length: 25 }, () => "backspace"),
      exitCommand: "/quit",
      localCommand: "/usage",
      async trust(r) {
        r.keys("enter");
      },
      async setMode(r) {
        r.keys("shift+tab");
        await r.quiet(800);
      },
      otherMode: "plan",
      // A model family: the effort is the session's (`--model gemini-4-carbon-low` at the restart).
      otherModel: "gemini-4-carbon",
      // The effort is part of the model id (`--effort` is refused for these ids): another effort is another model id.
      effort: { resumeModel: "gemini-4-neon-medium" },
      fork: "command",
      form: { next: "tab" },
      skip: {
        "permission-hold-expire": "❌ no permission hook",
        "usage-limit": "⚠️ cannot be reached on demand without spending the account's quota",
        "permission-edit": "❌ no way to change the arguments",
        "permission-release": "— does not apply",
        goal: "❌ no goals: /goal is an unknown command in agy 1.5.21",
        review: "❌ no review command: /review is an unknown command in agy 1.5.21",
        "prompt-suggestion": "❌ no prompt suggestions",
        "question-subagent": "❌ sub-agents have no ask_question tool since agy 1.6.0 (recorded on 1.5.21 to 1.5.32)",
      },
    },
  };
  return profile;
}
