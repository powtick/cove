/**
 * Codex's capability script, driven by the recorded fixtures
 * (`fixtures/codex/<version>/`): each stimulus plays a slice of a recording
 * into the conformance World, with the recording's thread id, rollout file,
 * prompt and reply texts replaced by the case's, and `ordinal` numbered on
 * per session as Codex does across a thread. A turn's records carry the
 * turn id the session's running turn has in the script; call ids stay the
 * same within a session, message ids are new each time.
 *
 * Codex has no session before the first prompt: the first delivery plays the
 * thread's opening records (SessionStart, session_meta, the turn context).
 * Dialogs, pickers and the transcript view are recorded screens
 * (`test/screens/`), played where the step machines wait for them.
 *
 * Only types come from @agent-bridge/conformance; the repository test hands
 * the kit over (`agentScripts` of @agent-bridge/conformance).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentScript, ScriptKit, World } from "@agent-bridge/conformance";
import type { RawRecord } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { codex, PERMISSION_PRESETS } from "../src/index.js";

/** A screen recorded from Codex 0.167.0 (`test/screens/`), with lines changed. */
function recorded(name: string, ...edits: [RegExp, string][]): ScreenSnapshot {
  const screen = JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
  if (edits.length === 0) return screen;
  return { ...screen, lines: screen.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)) };
}

/** A picker screen with the row whose label is `label` selected. */
function picking(name: string, label: string): ScreenSnapshot {
  const s = recorded(name);
  return { ...s, lines: s.lines.map((l) => (/^[ ›] \d+\. /.test(l) ? `${/^\d+\. (.*?)(\s{2,}|$)/.exec(l.slice(2))?.[1]?.replace(/ \(current\)$/, "") === label ? "›" : " "} ${l.slice(2)}` : l)) };
}

/** The reasoning levels of the `/model` picker, `level` selected. */
function levels(level: string): ScreenSnapshot {
  const rows = ["Low", "Medium", "High", "Extra high"];
  const at = rows.findIndex((r) => r.toLowerCase() === level || (level === "xhigh" && r === "Extra high"));
  return {
    cols: 100,
    rows: 30,
    cursor: { row: 0, col: 0 },
    lines: ["  Select Reasoning Level for GPT-6-Luna", ...rows.map((r, i) => `${i === at ? "›" : " "} ${i + 1}. ${r}`), "  enter default · s session · esc back"],
  };
}

interface State {
  native: string;
  path: string;
  ordinal: number;
  started: boolean;
  /** The running turn's id, put in place of the recorded ones. */
  turn: string;
  turns: number;
  /** Message ids handed out so far. */
  messages: number;
  /** The session's index, for call ids of its own. */
  index: number;
}

const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default function script(kit: ScriptKit): AgentScript {
  let sessions = 0;
  const player = kit.player<State>({
    controls: { "background-stop-all": { command: "/stop", steps: 2 } },
    nativePath: (native) => `/path/to/user/.codex/sessions/2026/01/01/rollout-2026-01-01T00-00-00-${native}.jsonl`,
    fields: { native: "session_id", path: "transcript_path" },
    init: () => ({ ordinal: 0, started: false, turn: "", turns: 0, messages: 0, index: ++sessions }),
    rewrite(state, text) {
      try {
        const j = JSON.parse(text) as Record<string, unknown>;
        if (typeof j.ordinal !== "number") return text;
        j.ordinal = state.ordinal++;
        return JSON.stringify(j);
      } catch {
        return text;
      }
    },
    adopt: (state) => ({ ...state, started: true }),
  });
  /** Rollout lines of a scenario whose JSON matches: `type` and `payload.type` (and the item type of `item_completed`, the name of a call). */
  const lines = (scenario: string, type: string, payloadType?: string, itemType?: string): RawRecord[] =>
    kit.raw(scenario).filter((r) => {
      if (r.channel !== "transcript" || r.label !== undefined) return false;
      const j = kit.json(r) as { type?: string; payload?: { type?: string; name?: string; item?: { type?: string } } } | undefined;
      return j?.type === type && (payloadType === undefined || j.payload?.type === payloadType) && (itemType === undefined || j.payload?.item?.type === itemType || j.payload?.name === itemType);
    });
  const hooks = kit.hooks;
  const osc = kit.osc;

  /** The turn ids a scenario recorded. */
  const turnIds = (scenario: string): string[] =>
    [...new Set(kit.raw(scenario).flatMap((r) => [...kit.text(r).matchAll(/turn_id\\?":\\?"([0-9a-f-]{36})/g)].map((m) => m[1]!)))].filter((t) => THREAD.test(t));

  /**
   * Plays records of a scenario into a session: the turn ids are the running
   * turn's, the call ids the session's own, the message ids new.
   */
  const play = async (world: World, session: string, scenario: string, records: readonly RawRecord[], pairs: Record<string, string> = {}, options: { external?: boolean } = {}) => {
    const s = player.state(world, session);
    const ids: Record<string, string> = {};
    for (const t of turnIds(scenario)) if (s.turn !== "") ids[t] = s.turn;
    for (const r of records) {
      for (const m of kit.text(r).matchAll(/\b(call_[0-9a-f]{32}|exec-[0-9a-f-]{36})\b/g)) ids[m[1]!] ??= `${m[1]!.slice(0, 5)}s${s.index}-${m[1]!.slice(5, 13)}`;
      for (const m of kit.text(r).matchAll(/\b(msg_[0-9a-f]{20,})\b/g)) ids[m[1]!] ??= `msg_s${s.index}_${++s.messages}`;
    }
    await player.play(world, session, scenario, records, { ...ids, ...pairs }, options);
  };

  const PROMPT = "Reply with exactly one word: pong";
  const REPLY = "pong";
  const userMessage = (scenario: string) => lines(scenario, "event_msg", "item_completed", "UserMessage");

  /** The recorded steer: the second user message of the turn, and the prompt hook that came with it. */
  const steered = () => {
    const sc = "steer-while-working";
    const user = userMessage(sc).at(-1)!;
    const text = (kit.json(user) as { payload: { item: { content: { text?: string }[] } } }).payload.item.content.find((c) => c.text !== undefined)?.text ?? "";
    const hook = hooks(sc, "UserPromptSubmit")
      .filter((h) => kit.text(h).includes(JSON.stringify(text).slice(1, -1)))
      .slice(0, 1);
    return { sc, records: [...hook, user], text };
  };

  /** The screens of the transcript view, as the bridge's rewind step machine goes through it: back to before `prompt`. */
  const rewindView = async (world: World, session: string, prompt: string) => {
    const hint = recorded("ready", [/← for agents · \? for shortcuts/, "esc again to edit previous message"]);
    for (const screen of [hint, recorded("rewind-view", [/Reply with exactly: two/, prompt]), recorded("rewound", [/Reply with exactly: two/, prompt]), recorded("ready")])
      await world.screen(session, screen);
  };

  return {
    agent: codex,
    version: kit.version,
    background: player.background,
    async start(world, options = {}) {
      const id = `00000000-0000-7000-8000-${String(world.clients.size + world.store.sessions().length + 1).padStart(12, "0")}`;
      player.state(world, id);
      await world.open({
        id,
        agent: "codex",
        agent_version: kit.version,
        terminal: { writable: true, ...(options.size ?? world.size ?? kit.size), screen: true },
        facts: { codex_home: "/path/to/user/.codex" },
      });
      await play(world, id, "prompt-and-answer", osc("prompt-and-answer", "idle"));
      return id;
    },
    async ready(world, session) {
      player.state(world, session);
      await play(world, session, "prompt-and-answer", osc("prompt-and-answer", "idle"));
      await world.screen(session, recorded("ready"));
    },
    async deliver(world, session, text) {
      const s = player.state(world, session);
      s.turn = `turn-s${s.index}-${++s.turns}`;
      const typed = text ?? kit.lastTyped(world, session);
      const sc = "prompt-and-answer";
      const opening = s.started ? [] : [...hooks(sc, "SessionStart"), ...lines(sc, "session_meta"), ...lines(sc, "turn_context")];
      s.started = true;
      await play(world, session, sc, [...osc(sc, "working"), ...opening, ...lines(sc, "event_msg", "task_started"), ...hooks(sc, "UserPromptSubmit"), ...userMessage(sc)], { [PROMPT]: typed });
    },
    async deliverSteer(world, session, text) {
      // Enter while Codex works: the text joins the running turn as a user message of its own.
      const typed = text ?? kit.lastTyped(world, session);
      const steer = steered();
      await play(world, session, steer.sc, steer.records, { [steer.text]: typed });
    },
    async reply(world, session, text, options = {}) {
      const sc = "prompt-and-answer";
      // A reply means the thread exists: its opening records first, where nothing was delivered yet.
      const s = player.state(world, session);
      if (!s.started) {
        s.started = true;
        await play(world, session, sc, [...hooks(sc, "SessionStart"), ...lines(sc, "session_meta")]);
      }
      const answer = lines(sc, "event_msg", "item_completed", "AgentMessage");
      const id = /"id":"(msg_[0-9a-f]+)"/.exec(kit.text(answer[0]!))?.[1];
      await play(world, session, sc, answer, { [REPLY]: text, ...(options.id !== undefined && id ? { [id]: options.id } : {}) });
    },
    async endTurn(world, session, options = {}) {
      if (options.interrupted) {
        const sc = "interrupt";
        await play(world, session, sc, [...hooks(sc, "Interrupt"), ...lines(sc, "event_msg", "turn_aborted"), ...osc(sc, "idle")]);
        await world.screen(session, recorded("ready"));
        return;
      }
      const sc = "prompt-and-answer";
      await play(world, session, sc, [...hooks(sc, "Stop"), ...lines(sc, "event_msg", "task_complete"), ...osc(sc, "done")]);
    },
    async toolCall(world, session, id, name) {
      const sc = "tool-call";
      const call = lines(sc, "response_item", "custom_tool_call");
      const recorded = /"call_id":"([^"]+)"/.exec(kit.text(call[0]!))?.[1] ?? "";
      await play(world, session, sc, [...call, ...hooks(sc, "PreToolUse")], { [recorded]: id, "echo tool-call-ok": name });
    },
    async toolResult(world, session, id, output) {
      const sc = "tool-call";
      const call = lines(sc, "response_item", "custom_tool_call");
      const recorded = /"call_id":"([^"]+)"/.exec(kit.text(call[0]!))?.[1] ?? "";
      await play(world, session, sc, [...hooks(sc, "PostToolUse"), ...lines(sc, "event_msg", "item_completed", "CommandExecution"), ...lines(sc, "response_item", "custom_tool_call_output")], {
        [recorded]: id,
        "tool-call-ok": output,
      });
    },
    async permission(world, session, tool) {
      const before = new Set(kit.interactions(world));
      const sc = "permission-allow";
      const s = player.state(world, session);
      const from = player.identity(sc);
      const call = lines(sc, "response_item", "custom_tool_call").slice(0, 1);
      await play(world, session, sc, [...call, ...hooks(sc, "PreToolUse").slice(0, 1)], { "touch allowed.txt": tool });
      // Codex's permission hook runs before its dialog and is answered at once (no decision).
      const [request] = hooks(sc, "PermissionRequest");
      const payload = JSON.parse(
        kit.replace({ [from.path]: s.path, [from.native]: s.native, "touch allowed.txt": tool, ...Object.fromEntries(turnIds(sc).map((t) => [t, s.turn])) })(kit.text(request!)),
      ) as object;
      const held = world.hookLater("codex", payload, session);
      await world.settle();
      await play(world, session, sc, osc(sc, "blocked"));
      // The dialog, with all its options.
      await world.screen(session, recorded("permission", [/touch allowed\.txt/g, tool]));
      return {
        interaction:
          kit
            .interactions(world)
            .filter((i) => !before.has(i))
            .at(-1) ?? "",
        held,
      };
    },
    async answerAtTerminal(world, session, _interaction, option) {
      if (option === "deny" || option === "reject") {
        // Esc on the dialog: no, and the turn ends.
        const sc = "permission-deny";
        await play(world, session, sc, [...hooks(sc, "Interrupt"), ...lines(sc, "event_msg", "turn_aborted"), ...osc(sc, "idle")]);
        await world.screen(session, recorded("ready"));
        return;
      }
      const sc = "permission-allow";
      const done = [
        ...hooks(sc, "PostToolUse").slice(0, 1),
        ...lines(sc, "event_msg", "item_completed", "CommandExecution").slice(0, 1),
        ...lines(sc, "response_item", "custom_tool_call_output").slice(0, 1),
      ];
      await play(world, session, sc, [...osc(sc, "working"), ...done]);
      await world.screen(session, recorded("working"));
    },
    async todos(world, session, id, entries) {
      const sc = "question";
      const [call] = lines(sc, "response_item", "function_call");
      const [result] = lines(sc, "response_item", "function_call_output");
      const withPayload = (r: RawRecord, payload: object): RawRecord => ({ ...r, data: { text: JSON.stringify({ ...(kit.json(r) as object), payload: { ...payload, call_id: id } }) } });
      const plan = entries.map((e) => ({ step: e.text, status: e.status, active_text: e.active_text }));
      await play(world, session, sc, [
        withPayload(call!, { type: "function_call", name: "update_plan", arguments: JSON.stringify({ plan }) }),
        withPayload(result!, { type: "function_call_output", output: "Plan updated" }),
      ]);
    },
    async question(world, session, id, shape = {}) {
      const before = new Set(kit.interactions(world));
      const sc = "question";
      const [ask] = lines(sc, "response_item", "function_call", "request_user_input");
      const callId = /"call_id":"([^"]+)"/.exec(kit.text(ask!))?.[1] ?? "";
      // Several questions: the recorded one again under another id. (Codex has no several-choice question: every one is single.)
      const count = shape.count ?? 1;
      const line = kit.json(ask!) as { payload: { arguments: string } };
      const args = JSON.parse(line.payload.arguments) as { questions: Record<string, unknown>[] };
      const questions = Array.from({ length: count }, (_, i) => ({
        ...args.questions[0]!,
        ...(i > 0 ? { id: `${String(args.questions[0]!.id)}_${i + 1}`, question: `${String(args.questions[0]!.question)} (${i + 1})` } : {}),
      }));
      const asked: RawRecord = { ...ask!, data: { text: JSON.stringify({ ...line, payload: { ...line.payload, arguments: JSON.stringify({ ...args, questions }) } }) } };
      await play(world, session, sc, [asked, ...hooks(sc, "PreToolUse").slice(0, 1), ...osc(sc, "blocked")], { [callId]: `call-${id}` });
      await world.screen(session, recorded("question"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? id
      );
    },
    async planApproval(world, session) {
      // The plan, the end of the turn, then the menu on screen.
      const before = new Set(kit.interactions(world));
      const sc = "plan-approval";
      await play(world, session, sc, lines(sc, "event_msg", "item_completed", "Plan").slice(0, 1));
      await world.screen(session, recorded("plan"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? ""
      );
    },
    async dialog(world, session) {
      const before = new Set(kit.interactions(world));
      await world.screen(session, recorded("trust"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? ""
      );
    },
    async takeAnswer(world, session) {
      // The dialog took the keys and left the screen.
      await world.screen(session, recorded("ready"));
    },
    async rewind(world, session, turn) {
      // Codex shows a rewind in its records with the next segment; a client's rewind through the bridge shows at once.
      // A second client asks for it, and the screens of the transcript view answer the step machine.
      const helper = world.clients.get("rewinder") ?? (await world.connect("rewinder"));
      await helper.subscribe(session);
      const prompt = (helper.snapshot(session).items.find((i) => i.turn === turn && i.body.type === "user_message")?.body as { text?: string } | undefined)?.text ?? "";
      const preview = (await helper.call("session/rewind", { session, to: turn, preview: true })) as { token: string };
      const asked = helper.send({ method: "session/rewind", params: { session, token: preview.token, idempotency_key: `rewind-${turn}` } });
      await world.settle();
      await rewindView(world, session, prompt);
      const answer = helper.answers.get(asked);
      if (!answer?.ok) throw new Error(`the rewind did not happen: ${JSON.stringify(answer)}`);
    },
    takeRewind: (world, session, prompt) => rewindView(world, session, prompt),
    async forkStarted(world, from, session) {
      // `codex fork` starts a thread whose rollout refers to the original's for the history: its lines up to the next
      // ordinal, which end at the file's current size. Its own lines count on from there.
      const sc = "prompt-and-answer";
      const parent = player.state(world, from);
      const child = player.state(world, session);
      const end = parent.ordinal;
      const size = world.files.get(parent.path)?.length ?? 0;
      const recorded = player.identity(sc);
      const meta = kit.json(lines(sc, "session_meta")[0]!) as { payload: Record<string, unknown> };
      const base = { thread_id: parent.native, end_ordinal_exclusive: end, end_byte_offset: size };
      const line = {
        ...meta,
        ordinal: end,
        payload: { ...meta.payload, id: child.native, session_id: child.native, forked_from_id: parent.native, forked_from_ordinal_exclusive: end, history_base: base },
      };
      child.started = true;
      child.ordinal = end + 1;
      await world.append(child.path, kit.replace({ [recorded.native]: child.native })(JSON.stringify(line)));
      await play(world, session, sc, [...hooks(sc, "SessionStart"), ...osc(sc, "idle")]);
    },
    async configChanged(world, session, id, value) {
      // The screens the setting's step machine goes through, then the one that shows the new value.
      if (id === "collaboration") await world.screen(session, value === "plan" ? recorded("plan-mode") : recorded("ready"));
      else if (id === "mode") {
        const label = PERMISSION_PRESETS.find((p) => p.value === value)?.label ?? value;
        await world.screen(session, picking("permissions-picker", label));
        await world.screen(session, recorded("mode-switched", [/Read Only/, label]));
      } else if (id === "effort") {
        await world.screen(session, recorded("model-picker"));
        await world.screen(session, levels(value));
        await world.screen(session, recorded("ready", [/GPT-6-Luna low/, `GPT-6-Luna ${value}`]));
      } else if (id === "model") {
        await world.screen(session, recorded("ready", [/GPT-6-Luna low/, `${value} low`]));
      }
    },
    async deliverAttachment(world, session, part) {
      // A pasted image path becomes `[Image #1]` in the text, and the image a `local_image` part of the user message.
      const s = player.state(world, session);
      s.turn = `turn-s${s.index}-${++s.turns}`;
      const typed = kit
        .lastTyped(world, session)
        .split(/\s+/)
        .map((w) => (w.startsWith("/") ? "[Image #1]" : w))
        .join(" ");
      const sc = "attach-image";
      const user = userMessage(sc).slice(0, 1);
      const recordedText = (kit.json(user[0]!) as { payload: { item: { content: { type?: string; text?: string }[] } } }).payload.item.content.find((c) => c.type === "text")?.text ?? "";
      const opening = s.started ? [] : [...hooks("prompt-and-answer", "SessionStart"), ...lines("prompt-and-answer", "session_meta")];
      s.started = true;
      if (opening.length > 0) await play(world, session, "prompt-and-answer", opening);
      await play(world, session, sc, [...lines(sc, "event_msg", "task_started").slice(0, 1), ...user], {
        [recordedText]: typed,
        ...(part.type === "image" && part.mime && part.mime !== "image/png" ? { "image/png": part.mime } : {}),
      });
    },
    external: (world) => player.external(world),
    history: (world, native, text) => player.history(world, native, { [REPLY]: text }),
    inputBox: (world, session, text) => kit.inputBox(world, session, text),
  };
}
