// The standard scenarios of spec/conformance.md, as scripts. Each script
// launches the agent the way the product would, acts as the local user (or
// as a client, through the bridge, where the bridge can already do it), and
// waits for conditions, never for a fixed time. Prompts are short and ask
// for little, so the cheap models answer fast. Wherever agents differ, the
// script asks the agent's profile (`r.agent`, adapters/<agent>/test/record.ts).
//
// What a client does, it does through the bridge (`r.client`, `r.clientAsk`)
// wherever the session offers the capability: the adapter's step machines
// then type it into the agent. An agent whose step machines do not exist yet
// gets the same done at the terminal, as its step machine will do it, and the
// fixture's notes say so; the recorder is meant to be run again then.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { BridgeConfig } from "@agent-bridge/bridge";

import { type AnswerParams, base64Decode, capabilityParams, type InputPart, type Interaction, utf8Encode } from "@agent-bridge/protocol";

import type { LaunchFeature, Permissions, RecordProfile } from "./profile.js";
import { HOOK_URL } from "./recorder.js";
import type { Run } from "./run.js";

export interface Scenario {
  readonly name: string;
  readonly description: string;
  /** Default `allow`; a profile may set other permissions for a scenario. */
  readonly permissions?: Permissions;
  /** Whether the workspace is trusted ahead of time. Default true. */
  readonly trusted?: boolean;
  /** Animations as the agent shows them by default (the basic scenarios keep that look); otherwise reduced. */
  readonly motion?: "default";
  /** Bridge settings beyond the defaults (written to `meta.json`; replays use them). */
  readonly config?: (ctx: { agent: string; version: string }) => Partial<BridgeConfig>;
  /** The version the product tells the bridge, to record what happens to another version than the one that runs. */
  readonly reportVersion?: (version: string) => string;
  run(r: Run): Promise<void>;
}

/** Whether a client of the bridge does it (the session offers the capability), rather than the terminal. */
const viaClient = (r: Run, card: string, session?: string): boolean => r.offers(card, session);

/** An option of an interaction by kind; options that write configuration only when asked for. */
function optionOf(i: Interaction, kind: string, persists = false): string | undefined {
  return i.options.find((o) => o.kind === kind && (o.persists === true) === persists)?.id;
}

/**
 * Submits a prompt that makes the agent ask, waits until its dialog is on
 * the screen and a client can answer it; returns the interaction as it is
 * then (the screen may have shown it again with all its options) and the
 * OSC 7501 mark to wait for the turn's end from.
 */
async function askedOf(r: Run, prompt: string, kind = "permission", label = "dialog"): Promise<{ interaction: Interaction; mark: number }> {
  const mark = await r.untilDialog(prompt, label);
  const shown = await r.interaction(kind);
  await r.quiet(600, 15_000).catch(() => undefined);
  return { interaction: r.current(shown.id) ?? shown, mark };
}

/** A client's answer through the bridge to the interaction's current showing. */
async function respond(r: Run, interaction: Interaction, params: Record<string, unknown>, what: string, method = "interaction/respond"): Promise<void> {
  const current = r.current(interaction.id) ?? interaction;
  await r.client(method, { session: r.main, interaction: current.id, occurrence: current.occurrence, ...params });
  r.note(`a client answered through the bridge: ${what}`);
}

/** The id of the running turn. */
const runningTurn = (r: Run, session?: string): string | undefined => r.rec.engine.session(session ?? r.main)?.state.turn;

/** The session's turns in order, as a client sees them now (subscribing again: a rewind starts a new epoch). */
async function turnsOf(r: Run, session?: string): Promise<string[]> {
  const phone = await r.phone();
  const answer = await phone.call("session/subscribe", { session: session ?? r.main });
  const turns = (answer.value as { snapshot?: { turns?: { id: string; pos: number }[] } } | undefined)?.snapshot?.turns ?? [];
  return [...turns].sort((a, b) => a.pos - b.pos).map((t) => t.id);
}

/** Launch, wait for the input box. */
export async function start(r: Run): Promise<void> {
  await r.launch();
  await r.ready();
  await r.agent.dialect.afterStart?.(r);
  await r.snap("ready");
}

/** Starts the agent with the environment switches a feature needs (the profile's), noted in the fixture. */
async function startWith(r: Run, feature: LaunchFeature | undefined): Promise<void> {
  if (!feature?.env) return start(r);
  await r.launch({ mode: "new" }, {}, { ...r.options.launch, env: feature.env });
  await r.ready();
  await r.snap("ready");
  if (feature.note) r.note(feature.note);
}

/** A resume through a client with other settings; the resumed agent is left at once. */
async function resumeWith(r: Run, config: Record<string, string>, key: string, what: string): Promise<void> {
  const phone = await r.rec.connect("phone");
  const resumed = await phone.call("session/resume", { session: r.main, config, idempotency_key: key }, 60_000);
  r.note(`session/resume with ${what}: ${resumed.ok ? "ok" : JSON.stringify(resumed.error).slice(0, 200)}`);
  if (!resumed.ok) return;
  await r.rec.until("the resumed process", () => r.rec.processes.get(r.main)?.alive === true, 30_000);
  await r.ready(180_000);
  await r.snap("resumed");
  await r.exit();
}

/** Waits for compaction to finish: the agent's hook for it, or the end of the turn it runs as. */
async function compacted(r: Run, mark: number, hooks: number): Promise<void> {
  const hook = r.agent.dialect.hooks.compacted;
  await r.rec.until(
    "compaction to finish",
    () =>
      r.rec.hooks.slice(hooks).some((h) => h.event === hook) ||
      r
        .p()
        .oscSeen.slice(mark)
        .some((s) => s.state === "done" || s.state === "idle"),
    300_000,
  );
}

/** A slow command agents run without refusing (some refuse a bare long `sleep`). */
const slow = (seconds: number) => `python3 -c 'import time; time.sleep(${seconds})' && echo slept-${seconds}`;

/** The permission-asking prompt: a command that writes in the workspace. */
const write = (r: Run) => {
  const base = "Run exactly this shell command and nothing else: touch allowed.txt";
  return r.agent.dialect.writePrompt?.(base) ?? base;
};

/** Writes a file into the workspace before the agent starts. */
function file(r: Run, name: string, text: string | Uint8Array): void {
  writeFileSync(join(r.ws.cwd, name), text);
}

/** A 2×2 PNG (a red, green, blue and white pixel). */
const TINY_PNG = base64Decode("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC")!;

/** Bridge settings that let clients create, resume and adopt sessions of this agent. */
export const lifecycle = ({ agent, version }: { agent: string; version: string }): Partial<BridgeConfig> => ({ lifecycle: { agents: [{ id: agent, version }] }, hook_url: HOOK_URL });

/** Input added while the agent works on a tool call: pasted, shown, sent into the turn with the agent's steer key, then the turn ends. */
async function steer(r: Run, seconds: number, word: string, timeoutMs: number): Promise<void> {
  await start(r);
  const mark = r.oscMark();
  const hooks = r.hookMark();
  await r.submit(`Run the shell command \`${slow(seconds)}\`, then reply with the word DONE.`);
  await r.toolRunning(mark, hooks);
  await r.snap("working");
  if (viaClient(r, "session.steering@1")) {
    await r.client("session/steer", { session: r.main, input_id: `steer-${word.toLowerCase()}`, parts: [{ type: "text", text: `Also add the word ${word} after DONE.` }], turn: runningTurn(r) });
    await r.waitScreen(new RegExp(word), 10_000).catch(() => r.note("the steered text did not show on the screen"));
  } else {
    r.paste(`Also add the word ${word} after DONE.`);
    await r.waitScreen(new RegExp(word), 10_000);
    r.keys(r.agent.dialect.steerKey);
  }
  await r.quiet(500);
  await r.snap("steered");
  await r.turnDone(mark, hooks, ["done", "idle"], timeoutMs);
  await r.quiet();
  await r.snap("answered");
  await r.exit();
}

/** A plan request that needs no questions. */
const PLAN = "Plan how to create a file named plan.txt containing the word planned. One step is enough; do not ask me questions.";

export const SCENARIOS: readonly Scenario[] = [
  {
    name: "prompt-and-answer",
    description: "One ordinary turn: a prompt typed at the terminal and a short answer, then the agent exits.",
    motion: "default",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: pong");
      await r.exit();
    },
  },
  {
    name: "tool-call",
    description: "The agent runs one shell command (allowed by the launch settings) and reports its output.",
    motion: "default",
    async run(r) {
      await start(r);
      await r.ask("Run the shell command `echo tool-call-ok` and reply with its output only.");
      await r.exit();
    },
  },
  {
    name: "file-edit",
    description: "The agent creates a file and then changes it (allowed by the launch settings).",
    async run(r) {
      await start(r);
      await r.ask("Create a file named hello.txt whose only line is: hello", "created");
      await r.ask("In hello.txt, change the line to: hello world", "changed");
      await r.exit();
    },
  },
  {
    name: "permission-allow",
    description:
      "A permission request for a shell command that writes, allowed by a client: once through the held hook (allow once), once by the keys of an option that does more than this call; at the terminal for an agent without the step machine.",
    permissions: "ask",
    async run(r) {
      await start(r);
      if (!viaClient(r, "interaction.permission@1")) {
        const mark = await r.untilDialog(write(r));
        await r.agent.dialect.allow(r);
        r.note("answered at the terminal: the option that allows once");
        await r.afterAnswer(mark);
        await r.exit();
        return;
      }
      await r.phone();
      const first = await askedOf(r, write(r));
      await respond(r, first.interaction, { option: optionOf(first.interaction, "allow_once") }, "allow once (the held hook)");
      await r.afterAnswer(first.mark);
      // An option that changes more than this call is pressed on the dialog.
      const secondPrompt = "Run exactly this shell command and nothing else: touch second.txt";
      const second = await askedOf(r, r.agent.dialect.writePrompt?.(secondPrompt) ?? secondPrompt, "permission", "dialog-2");
      const session = optionOf(second.interaction, "allow_session");
      if (session) {
        await respond(r, second.interaction, { option: session }, `${second.interaction.options.find((o) => o.id === session)?.label} (keys on the dialog)`);
        await r.afterAnswer(second.mark, "answered-2");
      } else {
        r.note("the second dialog offered no option for the session; allowed once");
        await respond(r, second.interaction, { option: optionOf(second.interaction, "allow_once") }, "allow once");
        await r.afterAnswer(second.mark, "answered-2");
      }
      await r.exit();
    },
  },
  {
    name: "permission-deny",
    description:
      "A permission request for a shell command, denied by a client with a reason (at the terminal with the agent's keys for an agent without the step machine; for some agents that also interrupts the turn).",
    permissions: "ask",
    async run(r) {
      await start(r);
      if (!viaClient(r, "interaction.permission@1")) {
        const mark = await r.untilDialog(write(r));
        await r.agent.dialect.deny(r);
        await r.afterAnswer(mark, "denied");
        await r.exit();
        return;
      }
      await r.phone();
      const asked = await askedOf(r, write(r));
      await respond(r, asked.interaction, { option: optionOf(asked.interaction, "deny"), reason: "Not now: do not create files in this repository." }, "deny, with a reason");
      await r.afterAnswer(asked.mark, "denied");
      await r.exit();
    },
  },
  {
    name: "permission-terminal-first",
    description: "A permission request with a client watching: answered at the terminal first; the client's answer comes late and is refused.",
    permissions: "ask",
    async run(r) {
      await start(r);
      const phone = await r.phone();
      const mark = await r.untilDialog(write(r));
      // What the client saw before the terminal answered.
      const shown = r.rec.engine.openInteractions(r.main).find((i) => i.kind === "permission");
      await r.agent.dialect.allow(r);
      await r.afterAnswer(mark);
      const late = await phone.call("interaction/respond", {
        session: r.main,
        interaction: shown?.id ?? "late",
        occurrence: shown?.occurrence ?? "1",
        option: (shown && optionOf(shown, "allow_once")) ?? "allow",
      });
      r.note(`the client's late answer: ${late.ok ? "accepted" : JSON.stringify(late.error).slice(0, 160)}`);
      await r.exit();
    },
  },
  {
    name: "permission-hold-expire",
    description:
      "A permission request whose hook the bridge holds until its budget runs out (the agent's dialog stays usable meanwhile); then a client answers it again, by keys on the dialog. Where the hook cannot be held: the dialog left open past the agent's own notification, then answered at the terminal.",
    permissions: "ask",
    async run(r) {
      await start(r);
      if (viaClient(r, "interaction.permission@1")) {
        await r.phone();
        const asked = await askedOf(r, write(r));
        // The hold ends after the adapter's budget (minutes): the hook is answered with no decision.
        await r.rec.until("the hold to expire", () => r.rec.notices.some((n) => n.kind === "diagnostic" && n.diagnostic.code === "hook_hold_expired"), 12 * 60_000);
        await r.quiet(1000, 30_000).catch(() => undefined);
        await r.snap("still-open");
        const again = r.current(asked.interaction.id);
        r.note(`after the budget: the interaction shown again (${again && again.occurrence !== asked.interaction.occurrence ? "a new occurrence" : "the same occurrence"})`);
        await respond(r, again ?? asked.interaction, { option: optionOf(again ?? asked.interaction, "allow_once") }, "allow once, by keys on the dialog (no hook held any more)");
        await r.afterAnswer(asked.mark);
        await r.exit();
        return;
      }
      const mark = await r.untilDialog(write(r));
      const notification = r.agent.dialect.hooks.notification;
      if (notification) await r.waitHook(notification, 0, 60_000).catch(() => r.note(`no ${notification} hook within a minute`));
      await r.snap("still-open");
      await r.agent.dialect.allow(r);
      await r.afterAnswer(mark);
      await r.exit();
    },
  },
  {
    name: "question",
    description:
      "The agent asks a single-choice question and the answer is picked at the terminal; then a question with several choices allowed (where the agent offers it); from a client, two questions at once, and two questions with the first skipped (where the card offers skipping).",
    async run(r) {
      await start(r);
      const { question, words } = r.agent.dialect;
      if (question?.planMode) {
        await r.planMode();
        r.note("questions exist only in plan mode: entered it first");
      }
      if (viaClient(r, "interaction.question@1")) {
        await r.phone();
        const byLabel = (i: Interaction, q: number, ...labels: string[]) => (i.questions?.[q]?.options ?? []).filter((o) => labels.some((l) => o.label.startsWith(l))).map((o) => o.id);
        const single = await askedOf(
          r,
          `Use your ${words.question} to ask me one question: which color do I prefer, with the options Red and Blue. Then reply with my answer only.`,
          "question",
          "question",
        );
        await respond(r, single.interaction, { answers: [{ question: single.interaction.questions![0]!.id, options: byLabel(single.interaction, 0, "Blue") }] }, "Blue");
        await r.afterAnswer(single.mark);
        if (question?.multi) {
          const multi = await askedOf(
            r,
            `Use your ${words.question} to ask me one multiple-choice question where I may pick several: which fruits do I like, with the options Apple, Pear and Plum. Then reply with my answer only.`,
            "question",
            "multi-question",
          );
          await respond(r, multi.interaction, { answers: [{ question: multi.interaction.questions![0]!.id, options: byLabel(multi.interaction, 0, "Apple", "Plum") }] }, "Apple and Plum");
          await r.afterAnswer(multi.mark, "multi-answered");
        }
        if (question?.multi || question?.several) {
          // Two questions at once, the second answered in the client's own words.
          const two = await askedOf(
            r,
            `Use your ${words.question} once to ask me two questions together: which color do I prefer (Red or Blue), and which pet do I prefer (Cat or Dog). Then reply with my two answers only.`,
            "question",
            "two-questions",
          );
          const qs = two.interaction.questions ?? [];
          await respond(
            r,
            two.interaction,
            { answers: qs.map((q, i) => (i === 0 ? { question: q.id, options: byLabel(two.interaction, 0, "Red") } : { question: q.id, text: "a parrot" })) },
            "Red, and a parrot as free text",
          );
          await r.afterAnswer(two.mark, "two-answered");
          const declared = capabilityParams(r.rec.engine.session(r.main)?.capabilities ?? {}, "interaction.question", 1) as AnswerParams | undefined;
          if (declared?.skip_questions === true) {
            // Two questions again, the first skipped: the agent gets only the second answer, as when it is skipped at the terminal.
            const skip = await askedOf(
              r,
              `Use your ${words.question} once to ask me two questions together: which season do I prefer (Summer or Winter), and which drink do I prefer (Tea or Coffee). Then reply with exactly the answers you received, one per question.`,
              "question",
              "skip-question",
            );
            const [season, drink] = skip.interaction.questions ?? [];
            await respond(
              r,
              skip.interaction,
              { answers: [{ question: drink!.id, options: byLabel(skip.interaction, 1, "Tea") }] },
              `the first question (${season?.text}) skipped, Tea for the second`,
            );
            await r.afterAnswer(skip.mark, "skip-answered");
          }
        }
        await r.exit();
        return;
      }
      if (question?.atTerminal) {
        await question.atTerminal(r);
        await r.exit();
        return;
      }
      const mark = await r.untilDialog(`Use your ${words.question} to ask me one question: which color do I prefer, with the options Red and Blue. Then reply with my answer only.`, "question");
      await r.choose(/^(✓ )?Blue\b/);
      await r.afterAnswer(mark);
      if (question?.multi) {
        const mark2 = await r.untilDialog(
          `Use your ${words.question} to ask me one multiple-choice question where I may pick several: which fruits do I like, with the options Apple, Pear and Plum. Then reply with my answer only.`,
          "multi-question",
        );
        await r.choose(/^\[?.?\]?\s*Apple\b/);
        await r.quiet(500);
        await r.choose(/^\[?.?\]?\s*Plum\b/);
        await r.quiet(500);
        await r.snap("multi-picked");
        await (r.agent.dialect.submitMulti?.(r) ?? r.keys("enter"));
        await r.afterAnswer(mark2, "multi-answered");
      }
      await r.exit();
    },
  },
  {
    name: "plan-approval",
    description: "Plan mode: the agent writes a plan and it is approved at the terminal (where the agent offers several ways to approve, more than one plan).",
    async run(r) {
      await start(r);
      await r.planMode();
      if (viaClient(r, "interaction.plan_approval@1")) {
        await r.phone();
        const byMode = (i: Interaction, mode: string) => i.options.find((o) => o.next_mode === mode)?.id ?? i.options.find((o) => o.kind.startsWith("allow") && !o.requires_text)?.id;
        const first = await askedOf(r, PLAN, "plan_approval", "plan-dialog");
        await respond(r, first.interaction, { option: byMode(first.interaction, "default") }, "approve, manual approval of edits next");
        // The agent carries out the plan; some then ask to review what they wrote (a walkthrough), and wait for it.
        const end = await r.waitOsc(["done", "idle", "blocked"], first.mark, 240_000);
        await r.quiet();
        await r.snap("approved-manual");
        // A second plan only where the agent offers more than one way to approve one.
        if (first.interaction.options.filter((o) => o.kind.startsWith("allow") && !o.requires_text).length < 2) {
          r.note(end === "blocked" ? "after carrying out the plan the agent asks to review another artifact; left waiting" : "one way to approve: one plan");
          await r.exit();
          return;
        }
        await r.planMode();
        const second = await askedOf(r, "Plan how to append the line again to plan.txt. One step is enough; do not ask me questions.", "plan_approval", "plan-dialog-2");
        await respond(r, second.interaction, { option: second.interaction.options.find((o) => o.kind.startsWith("allow") && !o.requires_text)?.id }, "approve with the first option");
        await r.afterAnswer(second.mark, "approved-1");
        await r.exit();
        return;
      }
      await r.agent.dialect.planApproval(r, PLAN);
      await r.exit();
    },
  },
  {
    name: "steer-while-working",
    description: "Input added while the agent works on a tool call, with the agent's key that sends it into the running turn.",
    async run(r) {
      await steer(r, 8, "BANANA", 240_000);
    },
  },
  {
    name: "steer-long-tool",
    description: "Input added early in a tool call that runs longer than 15 seconds; it is taken only when the tool call ends.",
    async run(r) {
      await steer(r, 20, "KIWI", 300_000);
    },
  },
  {
    name: "todo-update",
    description: "The agent writes a to-do list of two items and checks them off.",
    async run(r) {
      await startWith(r, r.agent.dialect.todos);
      const tool = r.agent.dialect.words.todo ?? "to-do list";
      await r.ask(`Use your ${tool} to track two steps: "say one" and "say two". Do both steps (just say the words), marking each one completed as you go.`);
      await r.exit();
    },
  },
  {
    name: "queue",
    description:
      "Another input sent while the agent works, with the agent's key that queues it, delivered after the turn ends (an agent that takes input at the next tool boundary gets a first turn without a tool call).",
    async run(r) {
      await start(r);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      if (r.agent.dialect.queueAtToolBoundary) {
        await r.submit(`Write the numbers from 1 to ${viaClient(r, "session.queue@1") ? 400 : 80}, separated by spaces, and nothing else.`);
        await r.waitOsc("working", mark, 60_000);
      } else {
        await r.submit(`Run the shell command \`${slow(6)}\`, then reply with the word FIRST.`);
        await r.toolRunning(mark, hooks);
      }
      if (viaClient(r, "session.queue@1")) {
        // The bridge holds it while the agent works (as the bridge sees it) and sends it once the turn ended.
        await r.rec.until("the bridge to see the agent work", () => r.rec.engine.session(r.main)?.state.activity === "working", 30_000);
        const queued = (await r.client("session/prompt", { session: r.main, input_id: "queued-1", parts: [{ type: "text", text: "Reply with the word SECOND." }], when_busy: "queue" })) as {
          state?: string;
        };
        r.note(`the client's prompt while the agent works: ${queued.state}`);
      } else {
        r.paste("Reply with the word SECOND.");
        await r.waitScreen(/SECOND/, 10_000);
        r.keys(r.agent.dialect.queueKey);
      }
      await r.p().emulator.drained();
      await r.snap("queued");
      const stop = r.agent.dialect.hooks.stop;
      await r.rec.until("the second turn", () => r.rec.hooks.slice(hooks).filter((h) => h.event === stop).length >= 2, 240_000);
      await r.quiet();
      await r.snap("answered");
      await r.exit();
    },
  },
  {
    name: "interrupt",
    description: "A running turn interrupted with Esc while a command runs.",
    async run(r) {
      await start(r);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      await r.submit(`Run the shell command \`${slow(30)}\`, then reply with the word DONE.`);
      await r.toolRunning(mark, hooks);
      await r.snap("working");
      const before = r.oscMark();
      if (viaClient(r, "session.interrupt@1")) await r.client("session/interrupt", { session: r.main, idempotency_key: "interrupt-1" });
      else r.keys("escape");
      await r.waitOsc(["idle", "done"], before, 30_000).catch(() => r.note("no idle/done report after the interrupt within 30 s"));
      await r.quiet();
      await r.snap("interrupted");
      await r.exit();
    },
  },
  {
    name: "interrupt-with-background",
    description: "The agent starts a command in the background and the turn is interrupted while it runs.",
    async run(r) {
      await start(r);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      await r.submit(`Start the shell command \`${slow(40)}\` ${r.agent.dialect.words.background} and do not wait for it, then run \`${slow(20)}\` in the foreground, then reply DONE.`);
      await r.toolRunning(mark, hooks);
      // The background command first, then the foreground one: interrupt while the second runs.
      const tool = r.agent.dialect.hooks.tool;
      await r.rec.until("a second command", () => r.rec.hooks.slice(hooks).filter((h) => h.event === tool).length >= 2, 60_000).catch(() => r.note("only one command started before the interruption"));
      await r.snap("working");
      const before = r.oscMark();
      if (viaClient(r, "session.interrupt@1")) await r.client("session/interrupt", { session: r.main, idempotency_key: "interrupt-1" });
      else r.keys("escape");
      await r.waitOsc(["idle", "done"], before, 60_000).catch(() => r.note("OSC 7501 did not leave working within 60 s after the interrupt (a background command still runs)"));
      await r.quiet();
      await r.snap("interrupted");
      await r.exit();
    },
  },
  {
    name: "resume",
    description: "A turn, the agent exits, a client resumes the session (bridge.lifecycle@1: the product relaunches it), and a second turn continues it.",
    config: lifecycle,
    async run(r) {
      await start(r);
      await r.ask("Remember the word MAPLE. Reply with OK.", "first");
      await r.exit();
      await r.rec.settle();
      const phone = await r.rec.connect("phone");
      const resumed = await phone.call("session/resume", { session: r.main, idempotency_key: "resume-1" }, 60_000);
      r.note(`session/resume: ${resumed.ok ? "ok" : JSON.stringify(resumed.error).slice(0, 200)}`);
      if (!resumed.ok) throw new Error("session/resume failed");
      await r.rec.until("the resumed process", () => (r.rec.processes.get(r.main)?.alive ?? false) === true, 30_000);
      await r.ready(180_000);
      await r.snap("resumed");
      await r.ask("Which word did I ask you to remember? Reply with it only.", "second");
      await r.exit();
    },
  },
  {
    name: "compaction",
    description: "A turn, then manual compaction (/compact).",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly: before compaction");
      const mark = r.oscMark();
      const hooks = r.hookMark();
      await r.slash("/compact");
      await compacted(r, mark, hooks);
      await r.quiet(2000);
      await r.ready();
      await r.snap("compacted");
      await r.exit();
    },
  },
  {
    name: "clear",
    description: "A turn, /clear (the agent starts a new native session in the same process), and a turn after it.",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly: before clear", "before");
      const hooks = r.hookMark();
      await r.slash("/clear");
      await r.quiet(1500);
      await r.ready();
      await r.snap("cleared");
      await r.ask("Reply with exactly: after clear", "after");
      r.note(
        `hooks after /clear: ${r.rec.hooks
          .slice(hooks)
          .map((h) => h.event)
          .join(", ")}`,
      );
      await r.exit();
    },
  },
  {
    name: "rewind",
    description: "Two turns, then a rewind in the agent's own UI to before the second one.",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly: one", "one");
      await r.ask("Reply with exactly: two", "two");
      await r.rewindTo("Reply with exactly: two");
      // The withdrawn prompt may be back in the input box; leave it.
      await r.exit();
    },
  },
  {
    name: "subagent",
    description: "The agent starts a sub-agent that runs one command and reports back.",
    async run(r) {
      await start(r);
      await r.ask(r.agent.dialect.words.subagent);
      // Background sub-agents report later: wait for the turn they wake.
      await r.quiet(3000, 120_000).catch(() => undefined);
      await r.ready(180_000);
      await r.snap("after");
      await r.exit();
    },
  },
  {
    name: "background-wake",
    description: "A command started in the background ends and wakes a new turn.",
    async run(r) {
      await start(r);
      await r.ask(`Start the shell command \`sleep 6; echo woke-up\` ${r.agent.dialect.words.background} and do not wait for it. Reply STARTED now; when it finishes, tell me its output.`, "started");
      const stop = r.agent.dialect.hooks.stop;
      const stops = r.rec.hooks.filter((h) => h.event === stop).length;
      await r.rec
        .until("a turn woken by the background command", () => r.rec.hooks.filter((h) => h.event === stop).length > stops, 90_000)
        .catch(() => r.note("no second turn within 90 s: the finished background command did not wake the agent"));
      await r.quiet();
      await r.snap("woken");
      await r.exit();
    },
  },
  {
    name: "usage-limit",
    description: "The usage limit is reached.",
    async run(r) {
      r.note("the usage limit cannot be reached on demand");
      throw new Error("not recordable: every profile skips it");
    },
  },
  {
    name: "error",
    description: "A tool fails (a command that exits non-zero); the agent reports it.",
    async run(r) {
      await start(r);
      await r.ask("Run the shell command `cat does-not-exist.txt` exactly once and tell me the error message only.");
      r.note("API errors cannot be triggered on demand here: only a failing tool is recorded");
      await r.exit();
    },
  },
  {
    name: "startup-dialog",
    description: "The trust dialog on first entering a directory that is not trusted, answered at the terminal with the option that trusts it (writes the isolated home's configuration only).",
    trusted: false,
    async run(r) {
      await r.launch();
      await r.rec.until("the trust dialog", () => /trust/i.test(r.screen()) && /(Yes|Trust)/.test(r.screen()), 60_000);
      await r.quiet(800);
      await r.snap("trust-dialog");
      await r.agent.dialect.trust(r);
      await r.ready();
      await r.snap("ready");
      await r.ask("Reply with exactly one word: trusted");
      await r.exit();
    },
  },
  {
    name: "external-session",
    description: "A session the user started without the product: the agent runs with hooks from its (isolated) global configuration and no ABP session id; the bridge observes it read-only.",
    async run(r) {
      await r.launchExternal();
      await r.ready(120_000);
      await r.snap("ready");
      await r.ask("Reply with exactly one word: observed");
      r.note(`sessions the bridge opened: ${r.rec.engine.sessions().length}`);
      await r.exit();
    },
  },
  {
    name: "local-typing",
    description:
      "Text typed locally and left in the input box (the input draft), while a client attached to the terminal sends input that is not typed (no terminal.input@1 for an untested version); then the text is cleared.",
    async run(r) {
      await start(r);
      const phone = await r.observer(true);
      r.type("draft text that stays");
      await r.waitScreen(/draft text that stays/);
      await r.quiet(600);
      await r.snap("draft");
      for (const o of phone.engine.terminalInput(1, utf8Encode("remote"))) if (o.type === "send") void r.rec.clientBytes(phone.conn, o.bytes);
      await r.quiet(600);
      await r.snap("after-remote");
      if (viaClient(r, "session.prompt@1")) {
        // A client's prompt while text the local user typed waits in the input box: nothing is typed over it.
        const answer = await phone.call("session/prompt", { session: r.main, input_id: "over-draft", parts: [{ type: "text", text: "Reply with exactly: from a client" }] });
        await r.quiet(600);
        const input = r.rec.engine.inputs(r.main).find((i) => i.id === "over-draft");
        r.note(`a client's prompt over the draft: ${answer.ok ? `accepted, then ${input?.state ?? "over"}` : JSON.stringify(answer.error).slice(0, 160)}`);
      }
      // Clear the draft the agent's way.
      r.keys(...r.agent.dialect.clearInput);
      await r.quiet(600);
      await r.snap("cleared");
      await r.exit();
    },
  },
  {
    name: "session-end",
    description: "The agent exits its normal way (its exit command).",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: bye");
      const hooks = r.hookMark();
      await r.slash(r.agent.dialect.exitCommand);
      await r.exited(30_000).catch(async () => {
        r.note("the exit command did not end the agent; Ctrl-C instead");
        await r.exit();
      });
      r.note(
        `hooks at exit: ${
          r.rec.hooks
            .slice(hooks)
            .map((h) => h.event)
            .join(", ") || "none"
        }`,
      );
    },
  },
  {
    name: "untested-version",
    description:
      "A version that is not in the tested list (the product reports the version as a pre-release of the one that runs): the bridge withholds every capability that writes to the agent; a client's prompt is refused.",
    reportVersion: (version) => `${version}-untested`,
    async run(r) {
      await start(r);
      const phone = await r.observer();
      const answer = await phone.call("session/prompt", { session: r.main, input_id: "in-1", parts: [{ type: "text", text: "Reply with exactly: from a client" }] });
      r.note(`session/prompt from a client: ${answer.ok ? "accepted" : JSON.stringify(answer.error).slice(0, 200)}`);
      await r.ask("Reply with exactly one word: local");
      await r.exit();
    },
  },
  {
    name: "create-session",
    description:
      "A client creates a session (bridge.lifecycle@1) with a first input: the bridge asks the product to launch the agent and types the first input once the agent is ready (at the terminal for an agent without the prompt step machine).",
    config: lifecycle,
    async run(r) {
      r.agent.beforeCreate?.(r);
      const mark = r.hookMark();
      const phone = await r.rec.connect("phone");
      const created = await phone.call(
        "session/create",
        { agent: r.agent.adapter.id, idempotency_key: "create-1", first_input: { input_id: "first-1", parts: [{ type: "text", text: "Reply with exactly one word: created" }] } },
        60_000,
      );
      r.note(`session/create: ${created.ok ? "ok" : JSON.stringify(created.error).slice(0, 200)}`);
      if (!created.ok) throw new Error("session/create failed");
      await r.rec.until("the launched agent", () => r.main !== "" && r.rec.processes.has(r.main), 30_000);
      await r.ready(180_000);
      await r.snap("ready");
      // The bridge types the first input once the agent is up; some agents take seconds before their prompt hook runs.
      const prompt = r.agent.dialect.hooks.prompt;
      const submitted = () => r.rec.hooks.slice(mark).some((h) => prompt.includes(h.event));
      await r.rec.until("the first input's prompt hook", submitted, 20_000).catch(() => undefined);
      if (submitted()) {
        await r.waitHook(r.agent.dialect.hooks.stop, mark);
      } else {
        r.note("the first input was not typed by the bridge; typed at the terminal");
        await r.ask("Reply with exactly one word: created");
      }
      await r.exit();
    },
  },
  {
    name: "close-session",
    description:
      "A client closes the session with `terminate` (the adapter's exit steps; the product stops the process when there are none or they take too long); before that, a second session is closed with `detach` (its agent keeps running) and exits its normal way.",
    config: lifecycle,
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: open");
      const phone = await r.rec.connect("phone");
      const second = await r.launch({ mode: "new" });
      await r.ready(120_000, second);
      const detached = await phone.call("session/close", { session: second, mode: "detach", idempotency_key: "close-detach" });
      r.note(`session/close detach: ${detached.ok ? "ok" : JSON.stringify(detached.error).slice(0, 160)}; the agent still runs: ${r.p(second).alive}`);
      await r.exit(second);
      const closed = await phone.call("session/close", { session: r.main, mode: "terminate", idempotency_key: "close-terminate" }, 60_000);
      r.note(`session/close terminate: ${closed.ok ? "ok" : JSON.stringify(closed.error).slice(0, 160)}`);
      await r.exited(30_000).catch(() => r.note("terminate did not end the process within 30 s"));
    },
  },
  {
    name: "adopt-external",
    description: "A session the user started outside the product (observed through the isolated global hooks) exits; a client adopts it and the product resumes it under the bridge.",
    config: lifecycle,
    async run(r) {
      await r.launchExternal();
      await r.ready(120_000);
      await r.ask("Remember the word CEDAR. Reply with OK.", "external");
      await r.exit();
      await r.rec.settle();
      const external = r.main;
      // Adopted only once the product told the bridge its process ended.
      await r.rec
        .until("the external process reported ended", () => r.rec.engine.session(external)?.state.presence === "exited", 30_000)
        .catch(() => r.note("the bridge did not see the external process end"));
      const phone = await r.rec.connect("phone");
      const adopted = await phone.call("session/adopt", { session: external, idempotency_key: "adopt-1" }, 60_000);
      r.note(`session/adopt: ${adopted.ok ? "ok" : JSON.stringify(adopted.error).slice(0, 200)}`);
      if (!adopted.ok) return;
      await r.rec.until("the adopted process", () => r.rec.processes.get(external)?.alive === true, 30_000);
      await r.ready(180_000);
      await r.ask("Which word did I ask you to remember? Reply with it only.", "adopted");
      await r.exit();
    },
  },
  {
    name: "bridge-restart",
    description:
      "The product restarts while the agent runs: a new bridge on the same store reattaches the live terminal, and a turn goes on after it. (A session that exited and is resumed is the resume scenario.)",
    config: lifecycle,
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: before", "before");
      await r.restartBridge();
      await r.snap("reattached");
      await r.ask("Reply with exactly one word: after", "after");
      await r.exit();
    },
  },
  {
    name: "import-history",
    description: "Sessions already in the agent's (isolated) history are imported by a client (bridge.import@1), and one is opened.",
    config: ({ agent, version }) => ({ import: { agents: [agent] }, ...lifecycle({ agent, version }) }),
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: history");
      await r.exit();
      const phone = await r.rec.connect("phone");
      const imported = await phone.call("sessions/import", { agent: r.agent.adapter.id, limit: 5 }, 60_000);
      r.note(`sessions/import: ${JSON.stringify(imported.ok ? imported.value : imported.error).slice(0, 200)}`);
      const list = await phone.call("sessions/list", {});
      r.note(`sessions/list after import: ${list.ok ? ((list.value as { sessions: unknown[] }).sessions.length ?? 0) : "error"} sessions`);
    },
  },
  {
    name: "set-mode",
    description: "The permission mode switched in place with the agent's keys or command, then by exiting and resuming with another mode.",
    config: lifecycle,
    async run(r) {
      await start(r);
      // Some agents report their settings only with a turn.
      if (viaClient(r, "session.config@1") && !r.config().some((c) => c.id === "mode")) await r.ask("Reply with exactly one word: ready", "first");
      const mode = r.config().find((c) => c.id === "mode" && c.applies === "now");
      if (viaClient(r, "session.config@1") && mode) {
        // Another mode the agent offers (the first choice that is not the current one).
        const value = (mode.choices ?? []).map((c) => c.value).find((v) => v !== mode.value) ?? "acceptEdits";
        const result = (await r.client("session/set_config", { session: r.main, id: "mode", value, idempotency_key: "mode-1" })) as { config?: { id: string; value: string }[] };
        r.note(`the mode after session/set_config ${value}: ${result.config?.find((c) => c.id === "mode")?.value}`);
      } else await r.agent.dialect.setMode(r);
      await r.snap("mode-switched");
      await r.ask("Reply with exactly one word: mode");
      await r.exit();
      await resumeWith(r, { mode: r.agent.dialect.otherMode }, "resume-mode", "another mode");
    },
  },
  {
    name: "set-model",
    description:
      "The model switched in place with the agent's picker where it does not save a default, then by exiting and resuming with another model; the isolated home's configuration is compared before and after.",
    config: lifecycle,
    async run(r) {
      const before = r.configSnapshot();
      await start(r);
      const otherModel = r.agent.dialect.otherModel;
      // Prompt only on the recording model. Capture the switch without buying a turn on another model.
      const viaConfig = viaClient(r, "session.config@1");
      if (viaConfig) await r.ask("Reply with exactly one word: model");
      const model = r.config().find((c) => c.id === "model");
      if (viaConfig && model?.settable) {
        const result = (await r.client("session/set_config", { session: r.main, id: "model", value: otherModel, idempotency_key: "model-1" }, 240_000)) as { restarted?: boolean };
        r.note(`session/set_config model ${otherModel}: restarted ${result.restarted}`);
        await r.rec.until("the restarted process", () => r.rec.processes.get(r.main)?.alive === true, 60_000);
        await r.ready(180_000);
        await r.snap("restarted");
        await r.exit();
        r.note(`global configuration of the isolated home changed: ${r.configChanged(before)}`);
        return;
      }
      const picker = r.agent.dialect.modelPicker;
      if (picker && !viaConfig) {
        await r.slash(picker);
        await r.quiet(1000);
        await r.snap("picker");
        r.keys("escape");
        await r.quiet(600);
      }
      if (!viaConfig) await r.ask("Reply with exactly one word: model");
      await r.exit();
      const other = r.agent.dialect.otherModel;
      await resumeWith(r, { model: other }, "resume-model", `model ${other}`);
      r.note(`global configuration of the isolated home changed: ${r.configChanged(before)}`);
    },
  },
  {
    name: "set-effort",
    description:
      "The reasoning effort switched in place where the agent has a command or picker for it, or by exiting and resuming with the model id of another effort; the isolated home's configuration is compared before and after.",
    config: lifecycle,
    async run(r) {
      const before = r.configSnapshot();
      await start(r);
      const effort = () => r.config().find((c) => c.id === "effort");
      if (viaClient(r, "session.config@1")) {
        // The post-switch screen verifies the new effort without a turn at that level.
        await r.ask("Reply with exactly one word: effort");
        const now = effort();
        if (now?.settable && now.applies === "restart") {
          // Applied by restarting the agent with the new effort (and the session's other launch settings).
          const value = (now.choices ?? []).map((c) => c.value).find((v) => v !== now.value && v !== "max") ?? "medium";
          const result = (await r.client("session/set_config", { session: r.main, id: "effort", value, idempotency_key: "effort-1" }, 240_000)) as { restarted?: boolean };
          r.note(`session/set_config effort ${value}: restarted ${result.restarted}`);
          await r.rec.until("the restarted process", () => r.rec.processes.get(r.main)?.alive === true, 60_000);
          await r.ready(180_000);
          await r.snap("restarted");
          await r.exit();
          r.note(`global configuration of the isolated home changed: ${r.configChanged(before)}`);
          return;
        }
        if (now?.applies === "now") {
          const value = (now.choices ?? []).map((c) => c.value).find((v) => v !== now.value && v !== "max") ?? "medium";
          const result = (await r.client("session/set_config", { session: r.main, id: "effort", value, idempotency_key: "effort-1" })) as { config?: { id: string; value: string }[] };
          r.note(`the effort after session/set_config ${value}: ${result.config?.find((c) => c.id === "effort")?.value}`);
          await r.quiet(800, 10_000).catch(() => undefined);
          await r.snap("effort");
          await r.exit();
          r.note(`global configuration of the isolated home changed: ${r.configChanged(before)}`);
          return;
        }
      }
      const { command, resumeModel } = r.agent.dialect.effort;
      if (command) {
        await r.slash(command);
        await r.quiet(1000);
        await r.snap("effort");
        if (r.agent.ready(r.screen())) r.note(`${command} changed nothing visible`);
        else r.keys("escape");
      }
      await r.quiet(600);
      await r.ask("Reply with exactly one word: effort");
      await r.exit();
      if (resumeModel) await resumeWith(r, { model: resumeModel }, "resume-effort", `the model id of another effort (${resumeModel})`);
      r.note(`global configuration of the isolated home changed: ${r.configChanged(before)}`);
    },
  },
  {
    name: "slash-command",
    description: "A client runs /compact after a turn with session/command (typed at the terminal for an agent without the command step machine).",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly: command");
      const phone = await r.phone();
      const hooks = r.hookMark();
      const mark = r.oscMark();
      const answer = await phone.call("session/command", { session: r.main, input_id: "cmd-1", name: "compact" });
      r.note(`session/command from a client: ${answer.ok ? "accepted" : JSON.stringify(answer.error).slice(0, 200)}`);
      if (!answer.ok) await r.slash("/compact");
      await compacted(r, mark, hooks);
      await r.quiet(2000);
      await r.ready();
      await r.snap("compacted");
      await r.exit();
    },
  },
  {
    name: "commands-list",
    description: "The slash command list: a custom command file where the agent reads them, and the completion menu after typing /.",
    async run(r) {
      r.customCommand("hello", "Say hello in one word.");
      await start(r);
      r.type("/");
      await r.quiet(800);
      await r.snap("menu");
      r.type("hel");
      await r.quiet(800);
      await r.snap("menu-filtered");
      for (let i = 0; i < 4; i++) r.keys("backspace");
      r.keys("escape");
      await r.quiet(600);
      await r.exit();
    },
  },
  {
    name: "attach-file",
    description: "A client sends an ordinary file with a space in its name. Only its staged path goes into the prompt.",
    async run(r) {
      await start(r);
      const name = "error report.log";
      const upload = join(r.ws.parent, name);
      writeFileSync(upload, "PRIVATE_FILE_BODY_7542\n");
      r.uploads.set("log-1", upload);
      await r.clientAsk([
        { type: "text", text: "Without opening the file or using tools, reply only with the basename from the Attachment line, including spaces." },
        { type: "attachment", ref: "log-1", mime: "text/plain", name },
      ]);
      await r.exit();
    },
  },
  {
    name: "attach-image",
    description: "An input with one image: the path of a PNG in the workspace pasted into the input box (the agents attach a pasted image path).",
    async run(r) {
      await start(r);
      if (viaClient(r, "input.attachments@1")) {
        // The client uploads it to the product, which stages it where the agent reads it when the bridge asks.
        const upload = join(r.ws.parent, "pixel.png");
        writeFileSync(upload, TINY_PNG);
        r.uploads.set("pixel-1", upload);
        const parts: InputPart[] = [
          { type: "text", text: "What is this image? Answer in five words or fewer." },
          { type: "image", ref: "pixel-1", mime: "image/png", name: "pixel.png" },
        ];
        await r.clientAsk(parts);
        await r.exit();
        return;
      }
      file(r, "pixel.png", TINY_PNG);
      r.paste(`${r.ws.cwd}/pixel.png`);
      await r.quiet(1000);
      await r.snap("pasted");
      r.paste(" What is this file? Answer in five words or fewer.");
      await r.quiet(500);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      r.keys("enter");
      await r.turnDone(mark, hooks, ["done", "idle"], 240_000);
      await r.quiet();
      await r.snap("answered");
      await r.exit();
    },
  },
  {
    name: "mention-file",
    description: "An input that refers to a file with @ (the completion menu, then the reference submitted).",
    async run(r) {
      file(r, "notes.txt", "The secret word is lantern.\n");
      await start(r);
      if (viaClient(r, "input.mentions@1")) {
        await r.clientAsk([
          { type: "text", text: "What is the secret word in" },
          { type: "file", path: "notes.txt" },
          { type: "text", text: "? Reply with the word only." },
        ]);
        await r.exit();
        return;
      }
      r.type("What is the secret word in @note");
      await r.quiet(1000);
      await r.snap("completion");
      // Accept the completion (Tab), then finish the sentence.
      r.keys("tab");
      await r.quiet(600);
      await r.snap("completed");
      if (!/notes\.txt/.test(r.screen())) r.type("s.txt");
      r.type(" ? Reply with the word only.");
      await r.quiet(300);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      r.keys("enter");
      await r.turnDone(mark, hooks, ["done", "idle"], 240_000);
      await r.quiet();
      await r.snap("answered");
      await r.exit();
    },
  },
  {
    name: "rewind-remote",
    description:
      "A client rewinds through the bridge (preview, then confirm): once the conversation only, once with the files restored too where the agent can; in the agent's own UI for an agent without the rewind step machine (the client's preview is recorded).",
    async run(r) {
      await start(r);
      await r.ask("Create a file named keep.txt containing: one", "one");
      await r.ask("Overwrite keep.txt so it contains: two", "two");
      if (viaClient(r, "session.rewind@1")) {
        await r.ask("Overwrite keep.txt so it contains: three", "three");
        const keep = async () =>
          (
            await Bun.file(join(r.ws.cwd, "keep.txt"))
              .text()
              .catch(() => "(missing)")
          ).trim();
        const rewind = async (turn: string, files: "keep" | "restore", label: string) => {
          // The agent may still be busy after an earlier rewind (reloading the conversation).
          await r.rec.until("the agent to be idle", () => r.rec.engine.session(r.main)?.state.activity === "idle", 30_000).catch(() => r.note("the agent was not idle before the rewind"));
          const preview = (await r.client("session/rewind", { session: r.main, to: turn, preview: true })) as { token: string; files: string[]; returns_text?: string };
          r.note(`preview: files ${JSON.stringify(preview.files)}, gives back ${JSON.stringify(preview.returns_text ?? "")}`);
          // Restoring files only where the agent offers it.
          if (!preview.files.includes(files)) files = "keep";
          await r.client("session/rewind", { session: r.main, token: preview.token, files, idempotency_key: `rewind-${label}` }, 60_000);
          await r.quiet(1500, 20_000).catch(() => undefined);
          await r.snap(label);
          r.note(`keep.txt after the rewind (files ${files}): ${await keep()}`);
        };
        // The conversation only: the file stays as the third turn left it.
        await rewind((await turnsOf(r)).at(-1)!, "keep", "rewound-keep");
        // Then with the files: back to before the second turn, keep.txt as the first turn wrote it.
        await rewind((await turnsOf(r)).at(-1)!, "restore", "rewound-restore");
        await r.exit();
        return;
      }
      const phone = await r.observer();
      const preview = await phone.call("session/rewind", { session: r.main, to: "t2", preview: true });
      r.note(`session/rewind preview from a client: ${preview.ok ? "ok" : JSON.stringify(preview.error).slice(0, 160)}`);
      await r.rewindTo("Overwrite keep.txt", /code and conversation/i);
      r.note(
        `keep.txt after the rewind: ${(
          await Bun.file(join(r.ws.cwd, "keep.txt"))
            .text()
            .catch(() => "(missing)")
        ).trim()}`,
      );
      await r.exit();
    },
  },
  {
    name: "edit-resend",
    description: "A rewind in the agent's UI, then the withdrawn prompt edited and sent again.",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly: first", "first");
      await r.ask("Reply with exactly: second", "second");
      if (viaClient(r, "session.rewind@1")) {
        const preview = (await r.client("session/rewind", { session: r.main, to: (await turnsOf(r)).at(-1)!, preview: true })) as { token: string; returns_text?: string };
        const mark = r.oscMark();
        const hooks = r.hookMark();
        const edited = (preview.returns_text ?? "Reply with exactly: second").replace(/second$/, "edited");
        await r.client("session/rewind", { session: r.main, token: preview.token, resend: { input_id: "resend-1", parts: [{ type: "text", text: edited }] }, idempotency_key: "edit-resend" }, 60_000);
        await r.turnDone(mark, hooks, ["done", "idle"], 240_000);
        await r.quiet();
        await r.snap("resent");
        await r.exit();
        return;
      }
      await r.rewindTo("Reply with exactly: second");
      // The withdrawn prompt is in the input box: change its last word and send it.
      for (let i = 0; i < "second".length; i++) r.keys("backspace");
      r.type("edited");
      await r.waitScreen(/edited/, 10_000);
      const mark = r.oscMark();
      const hooks = r.hookMark();
      r.keys("enter");
      await r.turnDone(mark, hooks, ["done", "idle"], 240_000);
      await r.quiet();
      await r.snap("resent");
      await r.exit();
    },
  },
  {
    name: "fork",
    description:
      "Forks of an exited session by a client (session/fork; the product launches them): at the latest point, then from the first turn (the agent forks at the latest point and the new process rewinds to the fork point). Without the step machines: a launch with mode fork, or the agent's own fork command.",
    config: lifecycle,
    async run(r) {
      await start(r);
      await r.ask("Remember the word BIRCH. Reply with OK.", "first");
      if (r.agent.dialect.fork === "command" && !viaClient(r, "session.fork@1")) {
        await r.slash("/fork");
        await r.quiet(1500);
        await r.snap("forked");
        await r.ask("Which word did I ask you to remember? Reply with it only.", "after-fork");
        await r.exit();
        return;
      }
      // A client forks through the bridge: a launch, or a process resumed on the original that forks in the agent's UI.
      if (viaClient(r, "session.fork@1")) {
        await r.ask("Also remember the word OAK. Reply with OK.", "second");
        const turns = await turnsOf(r);
        await r.exit();
        await r.rec.settle();
        // At the latest point, then from the first turn (the agent forks at the latest point and the new process rewinds).
        const promptHooks = () => r.rec.hooks.filter((h) => r.agent.dialect.hooks.prompt.includes(h.event)).length;
        const latestHooks = promptHooks();
        const latest = (await r.client("session/fork", { session: r.main, preview: true })) as { token: string; turns: number };
        const atLatest = (await r.client(
          "session/fork",
          {
            session: r.main,
            token: latest.token,
            idempotency_key: "fork-latest",
            first_input: { input_id: "fork-latest-1", parts: [{ type: "text", text: "Which words did I ask you to remember? Reply with them only." }] },
          },
          60_000,
        )) as { session: { id: string } };
        r.note(`fork at the latest point keeps ${latest.turns} turns`);
        await r.rec.until("the forked process", () => r.rec.processes.get(atLatest.session.id)?.alive === true, 30_000);
        // The first input goes in once the new agent is free (after the fork in the agent's UI, where it forks there).
        await r.rec.until("the latest fork's first input", () => promptHooks() > latestHooks, 240_000).catch(() => r.note("the latest fork's first input was not sent"));
        await r.waitOsc(["done", "idle"], r.oscMark(atLatest.session.id) - 1, 240_000, atLatest.session.id).catch(() => r.note("the latest fork's first turn did not end"));
        await r.quiet(1500, 60_000, atLatest.session.id);
        await r.snap("forked-latest", atLatest.session.id);
        await r.exit(atLatest.session.id);
        const hooks = promptHooks();
        const earlier = (await r.client("session/fork", { session: r.main, at: turns[0], preview: true })) as { token: string; turns: number };
        const atFirst = (await r.client(
          "session/fork",
          {
            session: r.main,
            token: earlier.token,
            idempotency_key: "fork-first",
            first_input: { input_id: "fork-first-1", parts: [{ type: "text", text: "Which words did I ask you to remember? Reply with them only." }] },
          },
          60_000,
        )) as { session: { id: string } };
        r.note(`fork from the first turn keeps ${earlier.turns} turn(s)`);
        r.exported = atFirst.session.id;
        r.note("the fixture holds the fork from the first turn; the session it was forked from and the fork at the latest point are in bridge.jsonl too");
        await r.rec.until("the forked process", () => r.rec.processes.get(atFirst.session.id)?.alive === true, 30_000);
        await r.rec.until("the fork's first input", () => promptHooks() > hooks, 240_000).catch(() => r.note("the fork's first input was not sent"));
        await r.waitOsc(["done", "idle"], r.oscMark(atFirst.session.id) - 1, 240_000, atFirst.session.id).catch(() => undefined);
        await r.quiet(1500, 60_000, atFirst.session.id);
        await r.snap("forked-first", atFirst.session.id);
        await r.exit(atFirst.session.id);
        return;
      }
      const native = r.nativeId();
      await r.exit();
      const forked = await r.launch({ mode: "fork", native_session: native });
      r.exported = forked;
      r.note("the fixture holds the forked session; the session it was forked from is in bridge.jsonl too");
      await r.ready(180_000, forked);
      await r.snap("forked", forked);
      await r.ask("Which word did I ask you to remember? Reply with it only.", "after-fork", forked);
      await r.exit(forked);
      r.note("forking from an earlier turn is not offered at launch; not recorded");
    },
  },
  {
    name: "plan-feedback",
    description: "At plan approval, the option that tells the agent what to change, with feedback typed at the terminal.",
    async run(r) {
      await start(r);
      await r.planMode();
      if (viaClient(r, "interaction.plan_approval@1")) {
        await r.phone();
        const asked = await askedOf(r, PLAN, "plan_approval", "plan-dialog");
        // The option that takes what to change (`requires_text`): a reason with any other option is dropped.
        const feedback = asked.interaction.options.find((o) => o.requires_text);
        await respond(r, asked.interaction, { option: feedback?.id, reason: "Use the word revised instead." }, `${feedback?.label}, with feedback`);
        // The agent plans again and asks again: left at the terminal.
        const end = await r.waitOsc(["done", "idle", "blocked"], asked.mark, 240_000);
        await r.quiet();
        await r.snap("after-feedback");
        if (end === "blocked") {
          r.keys("escape");
          await r.quiet(800);
        }
        // The feedback may go as a message of its own after the rejection: the agent plans again and may wait for a review again.
        await r.rec.until("the agent to settle", () => ["idle", "done", "blocked"].includes(r.p().state ?? ""), 240_000).catch(() => undefined);
        await r.quiet(3000, 240_000).catch(() => undefined);
        await r.exit();
        return;
      }
      await r.agent.dialect.planFeedback(r, PLAN);
      await r.exit();
    },
  },
  {
    name: "mcp-form",
    description:
      "A form request (elicitation) from an MCP server: a test server (tools/dev/src/record/mcp-form-server.ts) with one tool that asks for a name and a count; the form is filled in at the terminal where the agent shows one.",
    async run(r) {
      const extra = r.agent.mcp(r, r.mcpFormServer());
      await r.launch({ mode: "new" }, {}, { ...r.options.launch, extra });
      await r.ready();
      await r.snap("ready");
      const mark = r.oscMark();
      const hooks = r.hookMark();
      await r.submit("Call the ask_details tool of the form MCP server once, then tell me exactly what it returned.");
      // The form: a dialog of the agent's (OSC blocked), or the end of the turn when the agent shows none.
      let seen = await r.turnDone(mark, hooks, ["blocked", "done", "idle"], 180_000);
      await r.quiet(800, 20_000).catch(() => undefined);
      if (seen === "blocked") {
        // First the approval of the MCP tool call, where the agent asks for one.
        const before = r.oscMark();
        if (await r.agent.dialect.approveTool?.(r)) {
          seen = await r.waitOsc(["blocked", "done", "idle"], before, 180_000);
          await r.quiet(800, 20_000).catch(() => undefined);
        }
      }
      await r.snap("form");
      if (seen === "blocked" && viaClient(r, "interaction.form@1")) {
        const form = await r.interaction("form", 30_000).catch(() => undefined);
        if (form) {
          await respond(r, form, { values: { name: "Ada", count: 3 } }, "the form, filled in (keys typed into it)");
          await r.waitOsc(["done", "idle"], r.oscMark() - 1, 180_000).catch(() => r.note("the turn did not end after the form"));
          await r.quiet();
          await r.snap("answered");
          r.note(
            `hooks: ${r.rec.hooks
              .slice(hooks)
              .map((h) => h.event)
              .join(", ")}`,
          );
          await r.exit();
          return;
        }
        r.note("no form a client could answer: filled in at the terminal");
      }
      if (seen === "blocked" && r.agent.dialect.answerForm) {
        // The agent's own way (a form without fields).
        await r.agent.dialect.answerForm(r);
      } else if (seen === "blocked") {
        // The fields one under the other: type, move to the next, then to the button that accepts.
        const { next, toButton } = r.agent.dialect.form;
        r.type("Ada", "the name field");
        await r.quiet(400, 10_000).catch(() => undefined);
        r.keys(next);
        await r.quiet(400, 10_000).catch(() => undefined);
        r.type("3", "the count field");
        await r.quiet(400, 10_000).catch(() => undefined);
        if (toButton) r.keys(toButton);
        await r.quiet(400, 10_000).catch(() => undefined);
        await r.snap("form-filled");
        r.keys("enter");
        await r.quiet(800, 20_000).catch(() => undefined);
        if (r.p().state === "blocked") {
          await r.snap("form-confirm");
          r.keys("enter");
        }
      } else r.note(`no form dialog: the turn ended (${seen}) without one`);
      if (seen === "blocked") await r.waitOsc(["done", "idle"], r.oscMark() - 1, 180_000).catch(() => r.note("the turn did not end after the form"));
      await r.quiet();
      await r.snap("answered");
      r.note(
        `hooks: ${r.rec.hooks
          .slice(hooks)
          .map((h) => h.event)
          .join(", ")}`,
      );
      await r.exit();
    },
  },
  {
    name: "trust-dialog-remote",
    description:
      "The trust dialog of a new directory answered by a client with the option that trusts it (it writes the isolated home's configuration: allow_persist); at the terminal for an agent without the screen rules and step machine.",
    trusted: false,
    async run(r) {
      await r.launch();
      const phone = await r.phone();
      await r.rec.until("the trust dialog", () => /trust/i.test(r.screen()) && /(Yes|Trust)/.test(r.screen()), 60_000);
      await r.quiet(800);
      await r.snap("trust-dialog");
      if (viaClient(r, "interaction.dialog@1")) {
        const dialog = await r.interaction("dialog", 30_000);
        const trust = dialog.options.find((o) => o.persists);
        const refused = await phone.call("interaction/respond", { session: r.main, interaction: dialog.id, occurrence: dialog.occurrence, option: trust?.id });
        r.note(`without allow_persist: ${refused.ok ? "accepted" : JSON.stringify(refused.error).slice(0, 120)}`);
        await respond(r, dialog, { option: trust?.id, allow_persist: true }, `${trust?.label}, confirmed (allow_persist)`);
        await r.ready();
        await r.snap("ready");
        await r.exit();
        return;
      }
      const answer = await phone.call("interaction/respond", { session: r.main, interaction: "trust", occurrence: "1", option: "trust", allow_persist: true });
      r.note(`a client's answer: ${answer.ok ? "accepted" : JSON.stringify(answer.error).slice(0, 160)}`);
      await r.agent.dialect.trust(r);
      await r.ready();
      await r.snap("ready");
      await r.exit();
    },
  },
  {
    name: "permission-edit",
    description:
      "At the permission dialog, the answer that allows is changed the agent's way (edited arguments, or an instruction added to it); the agent then goes on with the change (and may ask again).",
    permissions: "ask",
    async run(r) {
      await start(r);
      if (viaClient(r, "interaction.edit_input@1")) {
        await r.phone();
        const asked = await askedOf(r, write(r));
        const input = (asked.interaction.subject?.input ?? {}) as Record<string, unknown>;
        const edited = { ...input, command: "touch amended.txt", description: "Create the empty file amended.txt" };
        await respond(r, asked.interaction, { edited_input: edited }, "allowed with the command changed to touch amended.txt", "interaction/approve_edited");
        await r.afterAnswer(asked.mark, "after");
        r.note(`files in the workspace: ${existsSync(join(r.ws.cwd, "amended.txt")) ? "amended.txt" : "no amended.txt"}${existsSync(join(r.ws.cwd, "allowed.txt")) ? ", allowed.txt" : ""}`);
        await r.exit();
        return;
      }
      const mark = await r.untilDialog(write(r));
      // Tab opens the amend field, where the instruction is typed.
      await r.agent.dialect.amend?.(r, "Name the file amended.txt instead.");
      await r.snap("amend-typed");
      r.keys("enter");
      // The tool runs; the agent may ask again for what the instruction made it do: allow it once.
      for (let i = 0; i < 3; i++) {
        const end = await r.waitOsc(["done", "idle", "blocked"], i === 0 ? mark : r.oscMark() - 1, 240_000);
        if (end !== "blocked") break;
        await r.quiet(600, 10_000).catch(() => undefined);
        await r.snap(`asked-again-${i + 1}`);
        await r.agent.dialect.allow(r);
      }
      await r.quiet(1500, 30_000).catch(() => undefined);
      await r.snap("after");
      await r.exit();
    },
  },
  {
    name: "permission-release",
    description: "A held permission request handed back to the terminal by a client (interaction/release: the hook gets no decision) and answered there.",
    permissions: "ask",
    async run(r) {
      await start(r);
      if (!viaClient(r, "interaction.release@1") || !viaClient(r, "interaction.permission@1")) throw new Error("not recordable: the agent's permission requests cannot be held");
      await r.phone();
      const asked = await askedOf(r, write(r));
      const current = r.current(asked.interaction.id) ?? asked.interaction;
      await r.client("interaction/release", { session: r.main, interaction: current.id, occurrence: current.occurrence });
      r.note(`after the release, answerable from: ${JSON.stringify(r.current(asked.interaction.id)?.answerable)}`);
      await r.quiet(800, 10_000).catch(() => undefined);
      await r.snap("released");
      await r.agent.dialect.allow(r);
      r.note("answered at the terminal: the option that allows once");
      await r.afterAnswer(asked.mark);
      await r.exit();
    },
  },
  {
    name: "goal",
    description: "A goal set with /goal <condition>, the turns it drives, and the goal view (/goal) and cleared, where the agent has goals.",
    async run(r) {
      await start(r);
      const actions = () => r.actions();
      if (viaClient(r, "session.actions@1") && actions().some((a) => a.kind === "set_goal")) {
        const mark = r.oscMark();
        const hooks = r.hookMark();
        await r.client("session/action", {
          session: r.main,
          action: actions().find((a) => a.kind === "set_goal")!.id,
          params: { text: "the file goal.txt exists and contains the word done" },
          input_id: "goal-1",
        });
        const end = await r.turnDone(mark, hooks, ["done", "idle", "blocked"], 300_000).catch(() => "none");
        await r.quiet(2000, 120_000).catch(() => undefined);
        await r.snap("goal-set");
        r.note(`after the set_goal action: ${end === "none" ? "no turn seen" : `a turn ended with ${end}`}`);
        if (r.p().state === "blocked") r.keys("escape");
        await r.ready(240_000).catch(() => r.keys("escape"));
        const clear = actions().find((a) => a.kind === "clear_goal");
        r.note(`clear_goal available: ${clear?.available}`);
        if (clear?.available) await r.client("session/action", { session: r.main, action: clear.id, input_id: "goal-2" });
        await r.quiet(1500, 20_000).catch(() => undefined);
        await r.snap("goal-cleared");
        await r.ready(60_000).catch(() => r.keys("escape"));
        await r.exit();
        return;
      }
      await r.slash("/goal");
      await r.quiet(1500, 20_000).catch(() => undefined);
      await r.snap("goal-view");
      if (!r.agent.ready(r.screen())) {
        r.keys("escape");
        await r.quiet(800, 10_000).catch(() => undefined);
      }
      const mark = r.oscMark();
      const hooks = r.hookMark();
      await r.slash("/goal the file goal.txt exists and contains the word done");
      const end = await r.turnDone(mark, hooks, ["done", "idle", "blocked"], 300_000).catch(() => "none");
      await r.quiet(2000, 120_000).catch(() => undefined);
      await r.snap("goal-set");
      r.note(`after /goal <condition>: ${end === "none" ? "the recorder saw no start of a turn (no prompt hook for a goal turn); see the screens" : `a turn ended with ${end}`}`);
      if (r.p().state === "blocked") r.keys("escape");
      await r.ready(240_000).catch(() => r.keys("escape"));
      await r.slash("/goal clear");
      await r.quiet(1500, 20_000).catch(() => undefined);
      await r.snap("goal-cleared");
      if (!r.agent.ready(r.screen())) r.keys("escape");
      await r.ready(60_000).catch(() => r.keys("escape"));
      await r.exit();
    },
  },
  {
    name: "review",
    description: "The review command on an uncommitted change, to see the records it produces.",
    async run(r) {
      file(r, "review-me.txt", "first line\n");
      await start(r);
      const review = r.actions().find((a) => a.kind === "review");
      const mark = r.oscMark();
      if (viaClient(r, "session.actions@1") && review) {
        await r.client("session/action", { session: r.main, action: review.id, input_id: "review-1" });
        // The bridge types it once the agent is free: the review starts after that.
        await r.waitOsc("working", mark, 60_000).catch(() => r.note("no working report after the review action"));
      } else await r.slash("/review");
      await r.quiet(1500, 20_000).catch(() => undefined);
      await r.snap("review");
      await r.agent.dialect.review?.(r);
      await r.rec
        .until("the review to finish", () => r.agent.ready(r.screen()) && (r.p().state === "done" || r.p().state === "idle"), 300_000)
        .catch(() => r.note("the review did not finish within 5 minutes"));
      await r.quiet();
      await r.snap("reviewed");
      await r.exit();
    },
  },
  {
    name: "prompt-suggestion",
    description: "The suggested next prompt shown dimmed in the input box after a turn.",
    async run(r) {
      await startWith(r, r.agent.dialect.suggestions);
      await r.ask("Create a file named idea.txt containing: an idea. Then reply DONE.");
      await r.quiet(3000);
      await r.snap("suggestion");
      await r.exit();
    },
  },
  {
    name: "local-command-output",
    description: "The output of a local command (cost, status or usage).",
    async run(r) {
      await start(r);
      await r.ask("Reply with exactly one word: cost");
      await r.slash(r.agent.dialect.localCommand);
      await r.quiet(1500);
      await r.snap("output");
      if (/esc Close/i.test(r.screen())) {
        r.keys("escape");
        await r.waitScreenGone(/esc Close/i);
      } else if (!r.agent.ready(r.screen())) {
        r.keys("escape");
        await r.quiet(600);
      }
      await r.exit();
    },
  },
  {
    name: "large-output",
    description: "A very large tool output (30 000 numbered lines).",
    async run(r) {
      await start(r);
      await r.ask("Run exactly this shell command once, with no pipe and no redirection: `seq 1 30000`. Then tell me only the last line of its output.");
      await r.exit();
    },
  },
];

/** An agent may supply its own native recording for a standard scenario. */
export function scenariosFor(agent: RecordProfile): Map<string, Scenario> {
  return new Map([...SCENARIOS, ...(agent.scenarios ?? [])].map((s) => [s.name, s]));
}
