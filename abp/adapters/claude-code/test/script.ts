/**
 * Claude Code's capability script, driven by the recorded fixtures
 * (`fixtures/claude-code/<version>/`): each stimulus plays a slice of a
 * recording into the conformance World, with the recording's native id,
 * record file, prompt and reply texts replaced by the case's, and fresh
 * uuids so a slice played twice does not repeat itself. The conversation
 * stays one chain: a user line without a parent hangs under the session's
 * last line.
 *
 * Only types come from @agent-bridge/conformance; the repository test hands
 * the kit over (`agentScripts` of @agent-bridge/conformance).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentScript, ScriptKit, World } from "@agent-bridge/conformance";
import { base64Encode, type RawRecord, utf8Encode } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { claudeCode } from "../src/index.js";

/** A screen recorded from Claude Code 2.1.322 (`test/screens/`), with lines changed. */
function recorded(name: string, ...edits: [RegExp, string][]): ScreenSnapshot {
  const screen = JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
  if (edits.length === 0) return screen;
  return { ...screen, lines: screen.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)), styles: [] };
}

/** The status line of each permission mode. */
const MODE_LINES: Record<string, string> = {
  default: "⏸ manual mode on · ? for shortcuts",
  acceptEdits: "⏵⏵ accept edits on (shift+tab to cycle)",
  plan: "⏸ plan mode on (shift+tab to cycle)",
  auto: "⏵⏵ auto mode on (shift+tab to cycle)",
};
const EFFORT_MARKS: Record<string, string> = { low: "○", medium: "◐", high: "●", xhigh: "◉", max: "◈" };

interface State {
  native: string;
  path: string;
  leaf: string | null;
  /** The command the last permission request asked about (the recorded one replaced). */
  asked?: string;
}

/** The screens of Claude Code's rewind view, one after the other as the step machine moves through it: back to before `prompt`. */
async function rewindView(world: World, session: string, prompt: string): Promise<void> {
  const recordedPrompt: [RegExp, string] = [/Overwrite keep\.txt so it contains: two/, prompt];
  for (const screen of [recorded("rewind-view"), recorded("rewind-picked", recordedPrompt), recorded("rewind-options", recordedPrompt), recorded("rewound", recordedPrompt), recorded("ready")]) {
    await world.screen(session, screen);
  }
}

export default function script(kit: ScriptKit): AgentScript {
  // Some monitor details stay open at "stopped" and require a fourth action, Escape.
  const cancelled = kit.fixtures.get("monitor-stop")?.screens.find(({ name }) => name.endsWith("-cancelled.json"));
  const dismiss = cancelled?.screen.lines.some((line) => /esc to close/i.test(line));
  const player = kit.player<State>({
    controls: {
      "background-stop": { command: "/tasks", steps: 4 },
      "monitor-stop": { command: "/tasks", steps: dismiss ? 4 : 3 },
      "subagent-stop": { command: "/tasks", steps: 3 },
      "subagent-message": { command: "/tasks", steps: 5 },
    },
    nativePath: (native) => `/path/to/user/.claude/projects/-path-to-repo/${native}.jsonl`,
    fields: { native: "session_id", path: "transcript_path" },
    init: () => ({ leaf: null }),
    backgroundMessage(scenario) {
      for (const record of kit.raw(scenario)) {
        if (record.channel !== "transcript") continue;
        const line = kit.json(record) as { isSidechain?: boolean; attachment?: { type?: string; origin?: { kind?: string }; prompt?: string } } | undefined;
        const attachment = line?.attachment;
        if (line?.isSidechain && attachment?.type === "queued_command" && attachment.origin?.kind === "human") return attachment.prompt;
      }
      return undefined;
    },
    // The conversation stays one chain: a user line without a parent hangs under the session's last line.
    rewrite(state, text) {
      try {
        const j = JSON.parse(text) as Record<string, unknown>;
        if (!("uuid" in j)) return text;
        if (j.parentUuid === null && j.type === "user" && state.leaf !== null) j.parentUuid = state.leaf;
        state.leaf = j.uuid as string;
        return JSON.stringify(j);
      } catch {
        return text;
      }
    },
  });
  /** Transcript lines of a scenario whose JSON matches. */
  const lines = (scenario: string, match: (line: Record<string, unknown>, text: string) => boolean): RawRecord[] =>
    kit.raw(scenario).filter((r) => {
      if (r.channel !== "transcript") return false;
      const j = kit.json(r) as Record<string, unknown> | undefined;
      return j !== undefined && match(j, kit.text(r));
    });
  const hooks = kit.hooks;
  const osc = kit.osc;

  /** Plays records of a scenario into a session: its native id and record file become the session's, uuids fresh, the chain kept. */
  const play = (world: World, session: string, scenario: string, records: readonly RawRecord[], pairs: Record<string, string> = {}, options: { external?: boolean } = {}) =>
    player.play(world, session, scenario, records, pairs, options);

  /** A recorded line of a scenario, its JSON changed by `edit` (the record otherwise as recorded). */
  const edited = (record: RawRecord, edit: (line: Record<string, unknown>) => void): RawRecord => {
    const line = kit.json(record) as Record<string, unknown>;
    edit(line);
    return { ...record, data: { text: JSON.stringify(line) } };
  };

  const PROMPT = "Reply with exactly one word: pong";
  const REPLY = "pong";
  const userLine = (j: Record<string, unknown>) => j.type === "user" && typeof (j.message as { content?: unknown })?.content === "string";
  function recordedTool() {
    const call = lines("tool-call", (j, t) => j.type === "assistant" && t.includes('"type":"tool_use"'));
    const { message } = kit.json(call[0]!) as { message: { content: { type: string; id?: string }[] } };
    const id = message.content.find((part) => part.type === "tool_use")?.id;
    if (!id) throw new Error("tool-call has no recorded tool id");
    return { call, id };
  }

  return {
    agent: claudeCode,
    version: kit.version,
    midTurnDelivery: true,
    background(world, session, scenario, phase, text) {
      const foreground = scenario === "background-wake-mid-turn" ? hooks(scenario, "PreToolUse")[1] : undefined;
      return player.background(world, session, scenario, phase, text, foreground);
    },
    async start(world, options = {}) {
      const id = `00000000-0000-7000-8000-${String(world.clients.size + world.store.sessions().length + 1).padStart(12, "0")}`;
      const s = player.state(world, id);
      await world.open({ id, agent: "claude-code", agent_version: kit.version, native_id: s.native, terminal: { writable: true, ...(options.size ?? world.size ?? kit.size), screen: true } });
      await play(world, id, "prompt-and-answer", [...hooks("prompt-and-answer", "SessionStart"), ...osc("prompt-and-answer", "idle")]);
      return id;
    },
    async ready(world, session) {
      player.state(world, session);
      await play(world, session, "prompt-and-answer", [...hooks("prompt-and-answer", "SessionStart"), ...osc("prompt-and-answer", "idle")]);
      await world.screen(session, recorded("ready"));
    },
    async deliver(world, session, text) {
      const typed = text ?? kit.lastTyped(world, session);
      const turn = lines("prompt-and-answer", (j) => userLine(j)).slice(0, 1);
      const prompt = lines("prompt-and-answer", (j) => j.type === "last-prompt").slice(0, 1);
      await play(world, session, "prompt-and-answer", [...osc("prompt-and-answer", "working"), ...hooks("prompt-and-answer", "UserPromptSubmit"), ...turn, ...prompt], { [PROMPT]: typed });
    },
    async deliverSteer(world, session, text) {
      // Typed while it works: queued, then taken into the turn at the next tool boundary.
      const typed = text ?? kit.lastTyped(world, session);
      const queued = lines("steer-while-working", (j) => j.type === "queue-operation" && (j.operation === "enqueue" || j.operation === "remove"));
      const joined = lines("steer-while-working", (j) => j.type === "attachment" && (j.attachment as { type?: string }).type === "queued_command");
      const recorded = (kit.json(queued[0]!) as { content?: string } | undefined)?.content ?? "";
      await play(world, session, "steer-while-working", [...queued.slice(0, 2), ...joined.slice(0, 1)], recorded ? { [recorded]: typed } : {});
    },
    async reply(world, session, text, options = {}) {
      const answer = lines("prompt-and-answer", (j, t) => j.type === "assistant" && t.includes(`"text":"${REPLY}"`));
      // The item id is the line's uuid: the one asked for, when it is.
      const uuid = (kit.json(answer[0]!) as { uuid?: string } | undefined)?.uuid;
      await play(world, session, "prompt-and-answer", answer, { [REPLY]: text, ...(options.id !== undefined && uuid ? { [uuid]: options.id } : {}) });
    },
    async endTurn(world, session, options = {}) {
      if (options.interrupted) {
        const cut = lines("interrupt", (j, t) => j.type === "user" && t.includes("[Request interrupted by user"));
        await play(world, session, "interrupt", [...cut, ...osc("interrupt", "idle")]);
        // A dialog it showed went with the interruption.
        if (player.state(world, session).asked !== undefined) await world.screen(session, recorded("ready"));
        return;
      }
      const after = lines("prompt-and-answer", (j) => j.type === "system" && (j.subtype === "stop_hook_summary" || j.subtype === "turn_duration"));
      await play(world, session, "prompt-and-answer", [...hooks("prompt-and-answer", "Stop"), ...after, ...osc("prompt-and-answer", "done")]);
    },
    async toolCall(world, session, id, name) {
      const { call, id: recorded } = recordedTool();
      await play(world, session, "tool-call", [...hooks("tool-call", "PreToolUse"), ...call], { [recorded]: id, "echo tool-call-ok": name });
    },
    async toolResult(world, session, id, output) {
      const { id: recorded } = recordedTool();
      const result = lines("tool-call", (j, t) => j.type === "user" && t.includes('"type":"tool_result"'));
      await play(world, session, "tool-call", [...hooks("tool-call", "PostToolUse"), ...result], { [recorded]: id, "tool-call-ok": output });
    },
    async permission(world, session, tool) {
      const before = new Set(kit.interactions(world));
      const s = player.state(world, session);
      const from = player.identity("permission-allow");
      const [request] = hooks("permission-allow", "PermissionRequest");
      s.asked = tool;
      // The call it asks about: its hook and its record line come first.
      const call = lines("permission-allow", (j, t) => j.type === "assistant" && t.includes('"type":"tool_use"'));
      await play(world, session, "permission-allow", [...hooks("permission-allow", "PreToolUse").slice(0, 1), ...call.slice(0, 1)], { "touch allowed.txt": tool });
      const payload = JSON.parse(kit.replace({ [from.path]: s.path, [from.native]: s.native, "touch allowed.txt": tool })(kit.text(request!))) as object;
      const held = world.hookLater("claude-code", payload, session);
      await world.settle();
      await play(world, session, "permission-allow", osc("permission-allow", "blocked"), { "touch allowed.txt": tool });
      // The dialog shows at the same time, with all its options.
      await world.screen(session, recorded("permission"));
      const opened = kit.interactions(world).filter((i) => !before.has(i));
      return { interaction: opened.at(-1) ?? "", held };
    },
    async answerAtTerminal(world, session, _interaction, option) {
      const scenario = option === "deny" || option === "reject" ? "permission-deny" : "permission-allow";
      const tail = kit
        .raw(scenario)
        .filter((r) => (r.channel === "hook" && (r.label === "PostToolUse" || r.label === "PermissionDenied")) || (r.channel === "transcript" && kit.text(r).includes('"type":"tool_result"')));
      const asked = player.state(world, session).asked;
      // The call it answers is the one `permission` played (from permission-allow).
      const callId = (scenario: string) =>
        /"tool_use_id":"([^"]+)"/.exec(
          kit
            .raw(scenario)
            .map((r) => kit.text(r))
            .find((t) => t.includes('"tool_use_id"')) ?? "",
        )?.[1];
      const recordedCall = callId(scenario);
      const playedCall = callId("permission-allow");
      await play(world, session, scenario, [...osc(scenario, "working"), ...tail], {
        ...(asked === undefined ? {} : { "touch allowed.txt": asked }),
        ...(recordedCall && playedCall && recordedCall !== playedCall ? { [recordedCall]: playedCall } : {}),
      });
      await world.screen(session, recorded("ready"));
    },
    async question(world, session, id, shape = {}) {
      const before = new Set(kit.interactions(world));
      const requests = hooks("question", "PermissionRequest");
      const request = shape.mode === "multi" ? (requests[1] ?? requests[0]!) : requests[0]!;
      // Several questions: the recorded one again under another header. Free text is the "other" every question has.
      const payload = kit.json(request) as { tool_input: { questions: Record<string, unknown>[] } };
      const count = shape.count ?? 1;
      const questions = Array.from({ length: count }, (_, i) => ({
        ...payload.tool_input.questions[0]!,
        ...(i > 0 ? { question: `${String(payload.tool_input.questions[0]!.question)} (${i + 1})`, header: `More ${i + 1}` } : {}),
      }));
      const s = player.state(world, session);
      const from = player.identity("question");
      const body = JSON.parse(kit.replace({ [from.path]: s.path, [from.native]: s.native })(JSON.stringify({ ...payload, tool_input: { ...payload.tool_input, questions } }))) as object;
      if (count === 1 && !shape.mode) {
        const call = lines("question", (j, t) => j.type === "assistant" && t.includes('"type":"tool_use"'));
        await play(world, session, "question", [...hooks("question", "PreToolUse").slice(0, 1), ...call.slice(0, 1)]);
        const picker = kit.fixtures.get("question")?.screens.find(({ name }) => name.endsWith("-question.json"));
        if (!picker) throw new Error("Missing the recorded single-choice question");
        await world.screen(session, picker.screen);
      }
      // Held: the bridge answers it once a client did.
      void world.hookLater("claude-code", body, session);
      await world.settle();
      await play(world, session, "question", osc("question", "blocked"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? id
      );
    },
    async form(world, session, id) {
      const before = new Set(kit.interactions(world));
      await play(world, session, "mcp-form", hooks("mcp-form", "Elicitation"));
      await world.screen(session, recorded("form"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? id
      );
    },
    async takeAnswer(world, session, interaction) {
      // A form first shows its buttons selected (the fields filled in), then leaves; other dialogs take the keys and leave.
      const kind = [...world.clients.values()].flatMap((c) => c.engine.session(session)?.interactions ?? []).find((i) => i.id === interaction)?.kind;
      if (kind === "form")
        await world.screen(
          session,
          recorded("form", [/^ {2}❯ \* Name: Type something…/, "    ✔ Name: x"], [/^ {6}Count: not set/, "    ✔ Count: 2"], [/^ {4}Accept {4}Decline/, "  ❯ Accept    Decline"]),
        );
      await world.screen(session, recorded("ready"));
    },
    async configChanged(world, session, id, value) {
      if (id === "mode") await world.screen(session, recorded("ready", [/⏸ manual mode on · \? for shortcuts/, MODE_LINES[value] ?? value]));
      else if (id === "effort") await world.screen(session, recorded("ready", [/● high · \/effort/, `${EFFORT_MARKS[value] ?? "●"} ${value} · /effort`]));
    },
    async deliverAttachment(world, session, part) {
      // A pasted image path becomes `[Image #N]` in the text, and the image goes into the user line.
      const typed = kit
        .lastTyped(world, session)
        .split(/\s+/)
        .map((w) => (w.startsWith("/") ? "[Image #1]" : w))
        .join(" ");
      const line = lines(
        "attach-image",
        (j) => j.type === "user" && Array.isArray((j.message as { content?: unknown })?.content) && (j.message as { content: { type?: string }[] }).content.some((c) => c.type === "image"),
      )[0]!;
      const recordedText = (kit.json(line) as { message: { content: { type?: string; text?: string }[] } }).message.content.find((c) => c.type === "text")?.text ?? "";
      const mime = part.type === "image" ? part.mime : undefined;
      await play(world, session, "attach-image", [...hooks("attach-image", "UserPromptSubmit").slice(0, 1), line], {
        [recordedText]: typed,
        ...(mime && mime !== "image/png" ? { "image/png": mime } : {}),
      });
    },
    async forkStarted(world, from, session) {
      // `--resume --fork-session` copies the conversation into the new session's file, under its own session id.
      const parent = player.state(world, from);
      const child = player.state(world, session);
      const copied = new TextDecoder()
        .decode(world.files.get(parent.path) ?? new Uint8Array())
        .split(parent.native)
        .join(child.native);
      world.files.set(child.path, utf8Encode(copied));
      child.leaf = parent.leaf;
      await play(world, session, "prompt-and-answer", [...hooks("prompt-and-answer", "SessionStart"), ...osc("prompt-and-answer", "idle")]);
    },
    async rewind(world, session, turn) {
      // Claude Code's records show a rewind in its own view only with the next message; a client's rewind through the
      // bridge shows at once. A second client asks for it, and the screens of the rewind view answer the step machine.
      const helper = world.clients.get("rewinder") ?? (await world.connect("rewinder"));
      await helper.subscribe(session);
      const prompt = (helper.snapshot(session).items.find((i) => i.turn === turn && i.body.type === "user_message")?.body as { text?: string } | undefined)?.text ?? "";
      await world.screen(session, recorded("ready"));
      const preview = (await helper.call("session/rewind", { session, to: turn, preview: true })) as { token: string };
      const asked = helper.send({ method: "session/rewind", params: { session, token: preview.token, idempotency_key: `rewind-${turn}` } });
      await world.settle();
      await rewindView(world, session, prompt);
      const answer = helper.answers.get(asked);
      if (!answer?.ok) throw new Error(`the rewind did not happen: ${JSON.stringify(answer)}`);
    },
    takeRewind: (world, session, prompt) => rewindView(world, session, prompt),
    external: (world) => player.external(world),
    history: (world, native, text) => player.history(world, native, { [REPLY]: text }),
    inputBox: (world, session, text) => kit.inputBox(world, session, text),
    async take(world, session, text) {
      const typed = text ?? kit.lastTyped(world, session);
      const queued = lines("steer-while-working", (j) => j.type === "queue-operation" && j.operation === "enqueue");
      const recorded = (kit.json(queued[0]!) as { content?: string } | undefined)?.content ?? "";
      await play(world, session, "steer-while-working", queued.slice(0, 1), recorded ? { [recorded]: typed } : {});
    },
    async planApproval(world, session) {
      const before = new Set(kit.interactions(world));
      const request = hooks("plan-approval", "PermissionRequest").filter((r) => kit.text(r).includes("ExitPlanMode"));
      await play(world, session, "plan-approval", [...request.slice(0, 1), ...osc("plan-approval", "blocked")]);
      await world.screen(session, recorded("plan"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? ""
      );
    },
    async todos(world, session, id, entries) {
      // The to-do tool as a whole list (`TodoWrite`), in the shape of the recorded task tool's call and result.
      const scenario = "todo-update";
      const call = lines(scenario, (j, t) => j.type === "assistant" && t.includes('"name":"TaskCreate"'))[0]!;
      const result = lines(scenario, (j, t) => j.type === "user" && t.includes('"type":"tool_result"') && t.includes("Task #1"))[0]!;
      const todos = entries.map((e) => ({ content: e.text, status: e.status, ...(e.active_text ? { activeForm: e.active_text } : {}) }));
      const use = edited(call, (line) => {
        (line.message as { content: unknown[] }).content = [{ type: "tool_use", id, name: "TodoWrite", input: { todos } }];
      });
      const done = edited(result, (line) => {
        (line.message as { content: unknown[] }).content = [{ type: "tool_result", tool_use_id: id, content: "Todos have been modified successfully." }];
        line.toolUseResult = { oldTodos: [], newTodos: todos };
      });
      await play(world, session, scenario, [use, done]);
    },
    async activity(world, session, text) {
      // What it does, as its OSC 7501 reports say it (the message is base64).
      const message = text === undefined ? "" : `:msg=${base64Encode(utf8Encode(text))}`;
      await world.output(session, `\x1b]7501;state=working:app=claude-code${message}\x07`);
    },
    async commandFile(world, name, description) {
      world.files.set(`${world.home}/.claude/commands/${name}.md`, utf8Encode(`---\ndescription: ${description}\n---\nDo it.\n`));
    },
    async skill(world, session, name) {
      const listing = lines("prompt-and-answer", (j) => j.type === "attachment" && (j.attachment as { type?: string }).type === "skill_listing")[0]!;
      await play(world, session, "prompt-and-answer", [
        edited(listing, (line) => {
          (line.attachment as { names: string[] }).names = [name];
        }),
      ]);
    },
    async title(world, session, title) {
      const named = lines("plan-approval", (j) => j.type === "ai-title")[0]!;
      await play(world, session, "plan-approval", [
        edited(named, (line) => {
          line.aiTitle = title;
        }),
      ]);
    },
    async dialog(world, session) {
      const before = new Set(kit.interactions(world));
      const trust = kit.trustScreen();
      if (trust) await world.screen(session, trust);
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? ""
      );
    },
  };
}
