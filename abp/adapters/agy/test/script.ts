/**
 * agy's capability script, driven by the recorded fixtures
 * (`fixtures/agy/<version>/`): each stimulus plays a slice of a recording
 * into the conformance World, with the recording's conversation id, record
 * file, prompt and reply texts replaced by the case's, fresh ids, and the
 * steps numbered on per session (`step_index` of the record, `stepIdx` of
 * the tool hooks, which name the step of a call's result; a step numbered
 * again is what a rewind looks like in agy's records).
 *
 * agy has no session before the first message: the first delivery plays its
 * SessionStart hook. It has no permission hook: dialogs are OSC 7501
 * `blocked` reports and the screen, recorded screens of `test/screens/`
 * played where the step machines wait for them.
 *
 * Only types come from @agent-bridge/conformance; the repository test hands
 * the kit over (`agentScripts` of @agent-bridge/conformance).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentScript, ScriptKit, World } from "@agent-bridge/conformance";
import type { RawRecord } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import { agy, transcriptPath } from "../src/index.js";

/** A screen recorded from agy (`test/screens/`), with lines changed. */
function recorded(name: string, ...edits: [RegExp, string][]): ScreenSnapshot {
  const screen = JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8")) as ScreenSnapshot;
  if (edits.length === 0) return screen;
  return { ...screen, lines: screen.lines.map((l) => edits.reduce((line, [from, to]) => line.replace(from, to), l)) };
}

/** The ready screen with the status line naming another agent mode (the default mode names none). */
function inMode(mode: string): ScreenSnapshot {
  return recorded("ready", [/auto · (Gemini 4 Neon · low)/, mode === "default" ? "$1" : `${mode} · $1`]);
}

interface State {
  native: string;
  path: string;
  /** The next step number of the session's conversation. */
  step: number;
  /** Recorded step numbers → the session's, for the slice being played. */
  map: Map<number, number>;
  /** The result step of each call the script started, by the case's call id. */
  calls: Map<string, number>;
  started: boolean;
}

export default function script(kit: ScriptKit): AgentScript {
  const player = kit.player<State>({
    controls: { "background-stop": { command: "/tasks", steps: 4 }, "schedule-cancel": { command: "/tasks", steps: 4, trailingScreens: 1 } },
    nativePath: (native) => transcriptPath("/path/to/user", native),
    fields: { native: "conversationId", path: "transcriptPath" },
    init: () => ({ step: 0, map: new Map(), calls: new Map(), started: false }),
    rewrite(state, text) {
      let j: Record<string, unknown>;
      try {
        j = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return text;
      }
      // A record line takes the next step (or the one its call was given); a tool hook names the step of its result.
      if (typeof j.step_index === "number") {
        const n = state.map.get(j.step_index) ?? state.step;
        state.map.set(j.step_index, n);
        j.step_index = n;
        state.step = Math.max(state.step, n + 1);
        return JSON.stringify(j);
      }
      if (typeof j.stepIdx === "number") {
        const n = state.map.get(j.stepIdx) ?? state.step;
        state.map.set(j.stepIdx, n);
        j.stepIdx = n;
        return JSON.stringify(j);
      }
      return text;
    },
    adopt: (state) => ({ ...state, started: true }),
  });
  /** Record lines of a scenario by `type` (and a text they contain). */
  const steps = (scenario: string, type: string, contains?: string): RawRecord[] =>
    kit
      .raw(scenario)
      .filter(
        (r) => r.channel === "transcript" && r.label === undefined && (kit.json(r) as { type?: string } | undefined)?.type === type && (contains === undefined || kit.text(r).includes(contains)),
      );
  const hooks = kit.hooks;
  // A startup auth check can report blocked before the first prompt.
  const osc = (scenario: string, state: string) =>
    kit
      .raw(scenario)
      .filter((r) => r.channel === "osc" && r.label === state && !kit.text(r).includes("kind=auth:"))
      .slice(0, 1);
  const stepOf = (record: RawRecord | undefined): number | undefined =>
    record === undefined ? undefined : ((kit.json(record) as { step_index?: number; stepIdx?: number } | undefined)?.step_index ?? (kit.json(record) as { stepIdx?: number }).stepIdx);

  /** Plays a slice with its own step numbering (`fixed`: recorded step numbers given in advance). */
  const play = async (world: World, session: string, scenario: string, records: readonly RawRecord[], pairs: Record<string, string> = {}, fixed: readonly [number, number][] = []) => {
    const s = player.state(world, session);
    s.map = new Map(fixed);
    await player.play(world, session, scenario, records, pairs);
  };

  const PROMPT = "Reply with exactly one word: pong";
  const REPLY = "pong";

  /** The ready screen after a fork in agy's UI: `Forked conversation.` and the way back. */
  const forked = (from: string) => recorded("forked", [/\/resume \S+/, `/resume ${from}`]);

  /**
   * A tool call of the slice `records` (its step, then its PreToolUse hook): the step the call's result will
   * have is kept for the call id, so the result played later lands on it.
   */
  const startCall = async (world: World, session: string, scenario: string, records: readonly RawRecord[], id: string, pairs: Record<string, string>) => {
    const s = player.state(world, session);
    const pre = records.find((r) => r.channel === "hook" && r.label === "PreToolUse");
    const resultStep = stepOf(pre);
    const call = s.step;
    await play(
      world,
      session,
      scenario,
      records,
      pairs,
      resultStep === undefined
        ? []
        : [
            [resultStep - 1, call],
            [resultStep, call + 1],
          ],
    );
    s.calls.set(id, call + 1);
    s.step = call + 2;
  };

  /** The result of a call the script started (its PostToolUse hook and its step). */
  const endCall = async (world: World, session: string, scenario: string, records: readonly RawRecord[], id: string, pairs: Record<string, string>) => {
    const s = player.state(world, session);
    const post = records.find((r) => r.channel === "hook" && r.label === "PostToolUse");
    const resultStep = stepOf(post);
    const own = s.calls.get(id) ?? s.step;
    await play(world, session, scenario, records, pairs, resultStep === undefined ? [] : [[resultStep, own]]);
    s.step = Math.max(s.step, own + 1);
  };

  /** The rewind view as the bridge's step machine goes through it: `/rewind` opens it, ↑ to the prompt, Enter. */
  const rewindView = async (world: World, session: string, prompt: string) => {
    const view = (selected: "prompt" | "current"): ScreenSnapshot => {
      const s = recorded("rewind-view");
      const lines = s.lines.map((l) =>
        l.replace(/^[> ] Reply with exactly: two$/, `${selected === "prompt" ? ">" : " "} ${prompt}`).replace(/^[> ] \(current\)$/, `${selected === "current" ? ">" : " "} (current)`),
      );
      return { ...s, lines };
    };
    // The input box first (the step machine waits for it), then the view `/rewind` opens.
    for (const screen of [recorded("ready"), view("current"), view("prompt"), recorded("rewound", [/Reply with exactly: two/, prompt]), recorded("ready")]) {
      await world.screen(session, screen);
      await world.settle();
    }
  };

  const script: AgentScript = {
    agent: agy,
    version: kit.version,
    background: player.background,
    async start(world, options = {}) {
      const id = `00000000-0000-7000-8000-${String(world.clients.size + world.store.sessions().length + 1).padStart(12, "0")}`;
      player.state(world, id);
      await world.open({ id, agent: "agy", agent_version: kit.version, terminal: { writable: true, ...(options.size ?? world.size ?? kit.size), screen: true } });
      await play(world, id, "prompt-and-answer", osc("prompt-and-answer", "idle"));
      return id;
    },
    async ready(world, session) {
      player.state(world, session);
      await play(world, session, "prompt-and-answer", osc("prompt-and-answer", "idle"));
      await world.screen(session, recorded("ready"));
      await world.settle();
      // A fork: the bridge types `/fork` in the process resumed on the original; agy goes on in the new conversation.
      const launch = world.launches.find((l) => l.session === session);
      if (launch?.mode === "fork" && world.typed(session).includes("/fork")) {
        const s = player.state(world, session);
        s.started = true;
        await world.screen(session, forked(launch.request.native_session ?? ""));
        await world.settle();
      }
    },
    async deliver(world, session, text) {
      const s = player.state(world, session);
      const typed = text ?? kit.lastTyped(world, session);
      const sc = "prompt-and-answer";
      const opening = s.started ? [] : hooks(sc, "SessionStart");
      s.started = true;
      await play(world, session, sc, [...osc(sc, "working"), ...opening, ...steps(sc, "USER_INPUT"), ...hooks(sc, "PreInvocation")], { [PROMPT]: typed });
    },
    async deliverSteer(world, session, text) {
      // Alt+M sent the text into the running turn: the same user message, inside the turn (the keys after the text are not part of it).
      await script.deliver!(world, session, (text ?? kit.lastTyped(world, session)).replace(/\x1b\[[0-9;:]*[A-Za-z~]|\x1b./g, ""));
    },
    async reply(world, session, text) {
      const sc = "prompt-and-answer";
      // A reply means the conversation exists: its session start first, where nothing was delivered yet.
      const s = player.state(world, session);
      if (!s.started) {
        s.started = true;
        await play(world, session, sc, hooks(sc, "SessionStart"));
      }
      await play(world, session, sc, steps(sc, "PLANNER_RESPONSE", `"content":"${REPLY}"`).slice(0, 1), { [REPLY]: text });
    },
    async endTurn(world, session, options = {}) {
      // An interrupted turn leaves no record and no Stop hook: only the idle report.
      if (options.interrupted) {
        await play(world, session, "interrupt", osc("interrupt", "idle"));
        await world.advance(2_000);
        await world.screen(session, recorded("ready"));
        return;
      }
      const sc = "prompt-and-answer";
      await play(world, session, sc, [...hooks(sc, "PostInvocation"), ...hooks(sc, "Stop"), ...osc(sc, "done")]);
      // The input box is back, with the status line under it (the agent mode shows only there).
      await world.screen(session, recorded("ready"));
    },
    async todos(world, session, id, entries) {
      const sc = "tool-call";
      const [call] = steps(sc, "PLANNER_RESPONSE", "tool_calls");
      const pre = hooks(sc, "PreToolUse")[0]!;
      const [result] = steps(sc, "GENERIC");
      const post = hooks(sc, "PostToolUse")[0]!;
      const tool = { name: "update_steps", args: { steps: entries.map((e) => ({ title: e.text, status: e.status === "completed" ? "done" : e.status, active_text: e.active_text })) } };
      const edit = (r: RawRecord, fields: object): RawRecord => ({ ...r, data: { text: JSON.stringify({ ...(kit.json(r) as object), ...fields }) } });
      await startCall(world, session, sc, [edit(call!, { tool_calls: [tool] }), edit(pre, { toolCall: { ...tool, id } })], id, {});
      await endCall(world, session, sc, [edit(post, { toolCall: { ...tool, id }, result: "OK" }), edit(result!, { content: "OK" })], id, {});
    },
    async toolCall(world, session, id, name) {
      const sc = "tool-call";
      const [pre] = hooks(sc, "PreToolUse");
      const recorded = (kit.json(pre!) as { toolCall?: { id?: string } } | undefined)?.toolCall?.id ?? "";
      await startCall(world, session, sc, [...steps(sc, "PLANNER_RESPONSE", "tool_calls").slice(0, 1), pre!], id, { [recorded]: id, "echo tool-call-ok": name });
    },
    async toolResult(world, session, id, output) {
      const sc = "tool-call";
      const [post] = hooks(sc, "PostToolUse");
      const recorded = (kit.json(post!) as { toolCall?: { id?: string } } | undefined)?.toolCall?.id ?? "";
      await endCall(world, session, sc, [post!, ...steps(sc, "GENERIC").slice(0, 1)], id, { [recorded]: id, "tool-call-ok": output });
    },
    async permission(world, session, tool) {
      const before = new Set(kit.interactions(world));
      const sc = "permission-allow";
      const [pre] = hooks(sc, "PreToolUse");
      const call = (kit.json(pre!) as { toolCall?: { id?: string } } | undefined)?.toolCall?.id ?? "";
      await startCall(world, session, sc, [...steps(sc, "PLANNER_RESPONSE", "tool_calls").slice(0, 1), pre!], call, { "touch allowed.txt": tool });
      // agy waits for its PreToolUse hook (answered at once), then shows its own dialog: no hook stays open for it.
      await play(world, session, sc, osc(sc, "blocked"));
      await world.screen(session, recorded("permission", [/touch allowed\.txt/g, tool]));
      const held = Promise.resolve({ status: 200, body: null as unknown });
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
      if (option === "deny" || option === "reject" || /^no/.test(option)) {
        // No on the dialog: the turn ends, interrupted.
        await play(world, session, "permission-deny", osc("permission-deny", "idle"));
        await world.advance(2_000);
        await world.screen(session, recorded("ready"));
        return;
      }
      const sc = "permission-allow";
      const [post] = hooks(sc, "PostToolUse");
      const call = (kit.json(post!) as { toolCall?: { id?: string } } | undefined)?.toolCall?.id ?? "";
      await world.screen(session, recorded("working"));
      await endCall(world, session, sc, [...osc(sc, "working"), post!, ...steps(sc, "GENERIC").slice(0, 1)], call, {});
    },
    async question(world, session, id, shape = {}) {
      const before = new Set(kit.interactions(world));
      const sc = "question";
      const [ask] = steps(sc, "PLANNER_RESPONSE", "ask_question");
      const pre = hooks(sc, "PreToolUse")[0]!;
      // Several questions: the recorded one again under another text; several choices: `is_multi_select`.
      const count = shape.count ?? 1;
      const line = kit.json(ask!) as { tool_calls: { name: string; args: { questions: Record<string, unknown>[] } }[] };
      const first = line.tool_calls[0]!.args.questions[0]!;
      const questions = Array.from({ length: count }, (_, i) => ({
        ...first,
        ...(i > 0 ? { question: `${String(first.question)} (${i + 1})` } : {}),
        ...(shape.mode === "multi" ? { is_multi_select: true } : {}),
      }));
      const asked: RawRecord = { ...ask!, data: { text: JSON.stringify({ ...line, tool_calls: [{ ...line.tool_calls[0]!, args: { questions } }] }) } };
      await startCall(world, session, sc, [asked, pre], `question-${id}`, { [(kit.json(pre) as { toolCall: { id: string } }).toolCall.id]: id });
      await play(world, session, sc, osc(sc, "blocked"));
      await world.screen(session, recorded("question"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? id
      );
    },
    async planApproval(world, session) {
      // The plan (a file written for review), the end of the turn, then the review it waits for (OSC blocked: "Approve plan").
      const before = new Set(kit.interactions(world));
      const sc = "plan-approval";
      const write = steps(sc, "PLANNER_RESPONSE", "RequestFeedback").slice(0, 1);
      const pre = hooks(sc, "PreToolUse")
        .filter((h) => kit.text(h).includes("RequestFeedback"))
        .slice(0, 1);
      const call = (kit.json(pre[0]!) as { toolCall?: { id?: string } } | undefined)?.toolCall?.id ?? "";
      await startCall(world, session, sc, [...write, ...pre], call, {});
      await endCall(
        world,
        session,
        sc,
        [
          ...hooks(sc, "PostToolUse")
            .filter((h) => kit.text(h).includes("RequestFeedback"))
            .slice(0, 1),
          ...steps(sc, "GENERIC").slice(0, 1),
        ],
        call,
        {},
      );
      await play(world, session, sc, [...hooks(sc, "Stop").slice(0, 1), ...osc(sc, "blocked")]);
      await world.screen(session, recorded("plan-waiting"));
      return (
        kit
          .interactions(world)
          .filter((i) => !before.has(i))
          .at(-1) ?? ""
      );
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
    async takeAnswer(world, session, interaction) {
      // The keys the bridge typed answered the dialog: it leaves the screen (the plan review opens its panel first).
      const kind = interaction.startsWith("plan-approval") ? "plan" : "dialog";
      if (kind === "plan") {
        await world.screen(session, recorded("review-panel"));
        await world.settle();
      }
      await world.screen(session, recorded("ready"));
      await world.settle();
    },
    async rewind(world, session, turn) {
      // agy writes nothing when it rewinds: a client's rewind through the bridge shows at once (its `done` record).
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
      // The new process resumes the original and the bridge types `/fork` there; agy goes on in a new conversation
      // whose record holds only its own steps, numbered on from the original's.
      const parent = player.state(world, from);
      const child = player.state(world, session);
      child.step = parent.step;
      await script.ready!(world, session);
      child.started = true;
    },
    async configChanged(world, session, id, value) {
      // The agent mode: Shift+Tab until the status line shows it.
      if (id === "mode")
        for (const mode of ["auto", "plan", "default", "accept-edits"]) {
          await world.screen(session, inMode(mode));
          await world.settle();
          if (mode === value) break;
        }
    },
    async deliverAttachment(world, session, part) {
      // A pasted image path is attached: the user message holds the text, and the image as `media`.
      const s = player.state(world, session);
      await world.screen(session, recorded("image-attached"));
      await world.settle();
      const typed = kit
        .lastTyped(world, session)
        .split(/\s+/)
        .filter((w) => !w.startsWith("/"))
        .join(" ");
      const sc = "attach-image";
      const user = steps(sc, "USER_INPUT").slice(0, 1);
      const recordedText = /<USER_REQUEST>\\n(.*?)\\n<\/USER_REQUEST>/.exec(kit.text(user[0]!))?.[1] ?? "";
      const opening = s.started ? [] : hooks(sc, "SessionStart");
      s.started = true;
      await play(world, session, sc, [...osc(sc, "working"), ...opening, ...user, ...hooks(sc, "PreInvocation").slice(0, 1)], {
        [recordedText]: typed,
        ...(part.type === "image" && part.mime && part.mime !== "image/png" ? { "image/png": part.mime } : {}),
      });
    },
    async activity(world, session, text) {
      // agy says what a call does in its own words (`toolSummary`): a call that runs, and its result to stop saying it.
      const sc = "tool-call";
      const [pre] = hooks(sc, "PreToolUse");
      const summary = (kit.json(pre!) as { toolCall: { args: { toolSummary: string } } }).toolCall.args.toolSummary;
      const recordedCall = (kit.json(pre!) as { toolCall?: { id?: string } }).toolCall?.id ?? "";
      const s = player.state(world, session);
      if (text !== undefined) {
        const id = `activity-${s.calls.size + 1}`;
        await startCall(world, session, sc, [...steps(sc, "PLANNER_RESPONSE", "tool_calls").slice(0, 1), pre!], id, { [recordedCall]: id, [summary]: text });
        return;
      }
      const id = [...s.calls.keys()].filter((k) => k.startsWith("activity-")).at(-1);
      if (id === undefined) return;
      await endCall(world, session, sc, [hooks(sc, "PostToolUse")[0]!, ...steps(sc, "GENERIC").slice(0, 1)], id, { [recordedCall]: id });
    },
    external: (world) => player.external(world),
    history: (world, native, text) => player.history(world, native, { [REPLY]: text }),
    inputBox: (world, session, text) => kit.inputBox(world, session, text),
  };
  return script;
}
