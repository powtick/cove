/**
 * Interactions: first answer wins, occurrences, the terminal first, held
 * hooks, persisting options, questions and forms, release, edited approval,
 * plan approvals and other dialogs answered by keys on the screen.
 */
import { defineAgent } from "@agent-bridge/adapter";
import type { AnswerParams, CommandParams, Interaction, Resolution } from "@agent-bridge/protocol";

import type { Answer, World, WorldClient } from "../world.js";
import { type CapabilityCase, check, define, equal } from "./case.js";
import type { AgentScript } from "./script.js";

const find = (world: World, conn: string, session: string, id: string): Interaction | undefined =>
  world.clients
    .get(conn)
    ?.snapshot(session)
    .interactions.find((i) => i.id === id);

/** The option of a kind (the agent names its options itself): the first that allows once, or denies. */
const optionOf = (interaction: Interaction, kind: "allow_once" | "deny"): string => {
  const prefix = kind === "deny" ? "deny" : "allow";
  const option = interaction.options.find((o) => o.kind === kind) ?? interaction.options.find((o) => o.kind.startsWith(prefix) && !o.persists);
  check(option !== undefined, `an option of kind ${kind}: ${JSON.stringify(interaction.options)}`);
  return option.id;
};

/** An answer to every question of a question interaction: its first option, or text where it has none. */
const answersFor = (interaction: Interaction) =>
  (interaction.questions ?? []).map((q) => (q.mode === "text" || (q.options ?? []).length === 0 ? { question: q.id, text: "this" } : { question: q.id, options: [q.options![0]!.id] }));

/**
 * Sends an answer and settles it: an agent that answers through a held hook
 * settles at once; one whose answer is typed into a dialog takes the keys
 * through `script.takeAnswer`. Returns the answer.
 */
async function answerThenTake(script: AgentScript, world: World, phone: WorldClient, session: string, interaction: string, params: CommandParams<"interaction/respond">): Promise<Answer> {
  const id = phone.send({ method: "interaction/respond", params });
  await settleTypedAnswer(script, world, session, interaction, phone, id);
  return phone.answers.get(id)!;
}

/** An answer typed into a dialog settles once the dialog took the keys (`script.takeAnswer`), not through a held hook. */
async function settleTypedAnswer(script: AgentScript, world: World, session: string, interaction: string, client: WorldClient, id: number | string): Promise<void> {
  await world.settle();
  if (!client.answers.has(id) && script.takeAnswer) await script.takeAnswer(world, session, interaction);
}

export const interactionCases: CapabilityCase[] = [
  define({
    card: "interaction.permission@1",
    title: "two clients answer: one wins, the other gets already_resolved with the resolution; everyone sees the same card",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm");
      const shown = find(world, "phone", session, interaction)!;
      check(shown.answerable.includes("client"), "answerable from a client");
      const first = phone.send({
        method: "interaction/respond",
        params: { session, interaction, occurrence: shown.occurrence, option: optionOf(shown, "allow_once"), ext: { _app: { who: "phone" } } },
      });
      const second = tablet.send({ method: "interaction/respond", params: { session, interaction, occurrence: shown.occurrence, option: optionOf(shown, "deny") } });
      await settleTypedAnswer(script, world, session, interaction, phone, first);
      const b = tablet.answers.get(second)!;
      const a = phone.answers.get(first)!;
      check(a.ok, "the first answer wins");
      check(!b.ok && (b.error.data?.name === "interaction_resolving" || b.error.data?.name === "already_resolved"), `the second one is told: ${JSON.stringify(b)}`);
      const resolution = (a.ok ? (a.value as { resolution: Resolution }).resolution : undefined)!;
      equal([resolution.outcome, resolution.by.route, resolution.ext], ["allowed", "client", { _app: { who: "phone" } }], "resolution");
      equal(find(world, "tablet", session, interaction)?.state, "resolved", "the other client sees it settled");
      const hookAnswer = await held;
      equal(hookAnswer.status, 200, "the held hook was answered");
      const late = await tablet.request("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: optionOf(shown, "deny") });
      check(!late.ok && late.error.data?.name === "already_resolved" && (late.error.data.current as { outcome?: string })?.outcome === "allowed", "late answers get the resolution");
    },
  }),

  define({
    card: "interaction.permission@1",
    title: "a wrong occurrence is stale and nothing is answered; invalid options are refused; persisting options need allow_persist",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction } = await script.permission!(world, session, "rm");
      const shown = find(world, "phone", session, interaction)!;
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: "old", option: optionOf(shown, "allow_once") }), "stale_request", "stale occurrence");
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: "nope" }), "invalid_params", "unknown option");
      const always = shown.options.find((o) => o.persists);
      check(always !== undefined, `an option that writes configuration: ${JSON.stringify(shown.options)}`);
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: always!.id }), "persist_not_confirmed", "persisting option");
      equal(find(world, "phone", session, interaction)?.state, "pending", "still pending");
      // Pressed on a dialog: settled once the dialog took the keys.
      const answered = await answerThenTake(script, world, phone, session, interaction, { session, interaction, occurrence: shown.occurrence, option: always.id, allow_persist: true });
      check(answered.ok, `answered after confirming: ${JSON.stringify(answered)}`);
      equal(find(world, "phone", session, interaction)?.resolution?.option, always.id, "answered after confirming");
    },
  }),

  define({
    card: "interaction.permission@1",
    title: "answered at the terminal first: resolved by the terminal, the held hook gets no decision, a late client answer is already_resolved",
    needs: ["deliver", "permission", "answerAtTerminal"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm");
      const shown = find(world, "phone", session, interaction)!;
      await script.answerAtTerminal!(world, session, interaction, "deny");
      const settled = find(world, "phone", session, interaction)!;
      equal([settled.state, settled.resolution?.by.route, settled.resolution?.outcome], ["resolved", "terminal", "denied"], "resolved at the terminal");
      const hook = await held;
      equal([hook.status, hook.body], [200, undefined], "no decision for the held hook");
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: optionOf(shown, "allow_once") }), "already_resolved", "late answer");
    },
  }),

  define({
    card: "interaction.permission@1",
    title: "a held hook that runs out of budget goes back with no decision and the interaction is a new occurrence",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm");
      const before = find(world, "phone", session, interaction)!;
      // Past any hold budget: below the agent's own hook timeout, at most ten minutes.
      await world.advance(10 * 60_000);
      const hook = await held;
      equal([hook.status, hook.body], [200, undefined], "no decision");
      const after = find(world, "phone", session, interaction)!;
      check(after.occurrence !== before.occurrence && after.state === "pending", "a new occurrence, still pending");
      check(world.diagnostics().includes("hook_hold_expired"), "a diagnostic says why");
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: before.occurrence, option: optionOf(before, "allow_once") }), "stale_request", "the old occurrence is stale");
    },
    applies: (script) => (script.agent.forms.terminal?.sources.hooks?.holdBudgetMs === undefined ? `${script.agent.id} holds no hook for a remote answer` : undefined),
  }),

  define({
    card: "interaction.release@1",
    title: "released interactions can only be answered at the terminal and the held hook is let go",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm");
      const shown = find(world, "phone", session, interaction)!;
      await phone.call("interaction/release", { session, interaction, occurrence: shown.occurrence });
      const hook = await held;
      equal([hook.status, hook.body], [200, undefined], "the hook got no decision");
      const after = find(world, "phone", session, interaction)!;
      equal(after.answerable, ["terminal"], "terminal only");
    },
  }),

  define({
    card: "interaction.edit_input@1",
    title: "approving with edited parameters answers the hook with them and marks the resolution edited",
    needs: ["deliver", "permission"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction, held } = await script.permission!(world, session, "rm -rf");
      const shown = find(world, "phone", session, interaction)!;
      const result = (await phone.call("interaction/approve_edited", { session, interaction, occurrence: shown.occurrence, edited_input: { command: "rm -i" } })) as { resolution: Resolution };
      equal([result.resolution.outcome, result.resolution.edited], ["allowed", true], "resolution");
      const hook = await held;
      check(JSON.stringify(hook.body).includes("rm -i"), `the hook got the edited input: ${JSON.stringify(hook.body)}`);
    },
  }),

  define({
    card: "interaction.question@1",
    title: "a question left open for hours keeps the session waiting, with its turn",
    needs: ["deliver", "question"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "ask me");
      await script.question!(world, session, "q-1");
      const state = () => phone.snapshot(session).session.state;
      const { turn } = state();
      for (const minutes of [31, 31]) {
        await world.advance(minutes * 60_000);
        equal([state().presence, state().activity, state().fresh, state().turn], ["live", "waiting", true, turn], "it still waits for the answer");
      }
    },
  }),

  define({
    card: "interaction.question@1",
    title: "one answer per question, options from the question; the answer is typed",
    needs: ["deliver", "question"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "ask me");
      const interaction = await script.question!(world, session, "q-1");
      const shown = find(world, "phone", session, interaction)!;
      const question = shown.questions![0]!;
      const [a, b] = (question.options ?? []).map((o) => o.id);
      check(a !== undefined && b !== undefined, `a question with two options: ${JSON.stringify(question)}`);
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, answers: [] }), "invalid_params", "no answer");
      for (const action of ["decline", "cancel"] as const) {
        equal(
          await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, action, answers: answersFor(shown) }),
          "invalid_params",
          "dismissal cannot submit answers",
        );
      }
      equal(
        await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, answers: [{ question: question.id, options: [a!, b!] }] }),
        "invalid_params",
        "two options for a single choice",
      );
      const typed = world.typed(session);
      const answered = await answerThenTake(script, world, phone, session, interaction, { session, interaction, occurrence: shown.occurrence, answers: [{ question: question.id, options: [b!] }] });
      check(answered.ok, `answered: ${JSON.stringify(answered)}`);
      const result = answered.value as { resolution: Resolution };
      equal([result.resolution.outcome, result.resolution.answers], ["answered", [{ question: question.id, options: [b!] }]], "resolution");
      // This answer reached the agent: typed with the chosen option, keys pressed on its dialog, or the reply to this question's held hook.
      const label = question.options!.find((o) => o.id === b)!.label;
      const typedNow = world.typed(session).slice(typed.length);
      const keys = script.takeAnswer !== undefined && typedNow !== "";
      check(typedNow.includes(`"${b}"`) || typedNow.includes(label) || keys || (await world.hookDecided(session, shown)), `the answer reached the agent: ${JSON.stringify(typedNow)}`);
    },
  }),

  ...(["decline", "cancel"] as const).map((action) =>
    define({
      card: "interaction.question@1",
      title: `${action} settles the whole question without answers`,
      needs: ["deliver", "question"],
      run: async ({ world, script }) => {
        const session = await script.start(world);
        const phone = await world.connect("phone");
        await phone.subscribe(session);
        await script.deliver!(world, session, "ask me");
        const interaction = await script.question!(world, session, "q-1");
        const shown = find(world, "phone", session, interaction)!;
        const target = { session, interaction, occurrence: shown.occurrence };
        equal(await phone.fails("interaction/respond", { ...target, action: "accept" }), "invalid_params", "accept needs answers");
        equal(await phone.fails("interaction/respond", { ...target, action, occurrence: "old" }), "stale_request", "stale dismissal");
        equal(await phone.fails("interaction/respond", { ...target, action, answers: [] }), "invalid_params", "omit even an empty list when dismissing");
        equal(find(world, "phone", session, interaction), shown, "invalid responses leave the question unchanged");
        const reply = await answerThenTake(script, world, phone, session, interaction, { ...target, action });
        check(reply.ok, `${action} succeeded: ${JSON.stringify(reply)}`);
        const { resolution } = reply.value as { resolution: Resolution };
        equal([resolution.outcome, resolution.by.route, resolution.answers], [action === "decline" ? "denied" : "cancelled", "client", undefined], "resolution");
        const card = find(world, "phone", session, interaction)!;
        equal([card.state, card.resolution], ["resolved", resolution], "subscriber sees the same resolution");
      },
    }),
  ),

  define({
    card: "interaction.question@1",
    title: "an answer leaves some questions of a set out only where the card declares skip_questions",
    needs: ["deliver", "question"],
    applies: (script) => {
      const params = (script.agent.capabilities?.["interaction.question@1"]?.params ?? {}) as AnswerParams;
      if (params.multi_question !== true) return `${script.agent.id} asks one question at a time`;
      // Skipping on screen walks the agent's own picker question by question; the adapter's tests check those keys against its recordings.
      if (params.skip_questions === true && script.takeAnswer !== undefined && script.agent.forms.terminal?.sources.hooks?.holdBudgetMs === undefined) {
        return `${script.agent.id} skips questions by keys on its picker, checked in its own tests`;
      }
      return undefined;
    },
    run: async (ctx) => {
      const { script } = ctx;
      const declared = script.agent.capabilities!["interaction.question@1"]!;
      const ask = async (world: World) => {
        const session = await script.start(world);
        const phone = await world.connect("phone");
        await phone.subscribe(session);
        await script.deliver!(world, session, "ask me");
        const interaction = await script.question!(world, session, "q-two", { count: 2 });
        const card = find(world, "phone", session, interaction)!;
        equal([card.state, card.answerable.includes("client")], ["pending", true], "two questions, answerable from a client");
        return { session, phone, interaction, card, target: { session, interaction, occurrence: card.occurrence } };
      };
      // The same agent without the parameter: every question needs an answer.
      const strict = defineAgent({ ...script.agent, capabilities: { ...script.agent.capabilities, "interaction.question@1": { ...declared, params: { ...declared.params, skip_questions: false } } } });
      const other = await ask(ctx.world.another({ adapters: [strict] }));
      equal(await other.phone.fails("interaction/respond", { ...other.target, answers: answersFor(other.card).slice(1) }), "invalid_params", "a partial answer without skip_questions");
      if ((declared.params as AnswerParams | undefined)?.skip_questions !== true) return;

      const { world } = ctx;
      const { session, phone, interaction, card, target } = await ask(world);
      const [first, second] = answersFor(card);
      equal(await phone.fails("interaction/respond", { ...target, answers: [] }), "invalid_params", "skipping every question is decline");
      equal(await phone.fails("interaction/respond", { ...target, answers: [second!, second!] }), "invalid_params", "one answer per question");
      equal(await phone.fails("interaction/respond", { ...target, answers: [{ ...first!, question: "no-such-question" }] }), "invalid_params", "an unknown question");
      equal(find(world, "phone", session, interaction), card, "invalid responses leave the question unchanged");
      const reply = await answerThenTake(script, world, phone, session, interaction, { ...target, answers: [second!] });
      check(reply.ok, `the second question answered, the first skipped: ${JSON.stringify(reply)}`);
      const { resolution } = reply.value as { resolution: Resolution };
      equal([resolution.outcome, resolution.answers], ["answered", [second]], "resolution");
    },
  }),

  define({
    card: "interaction.question@1",
    title: "after the question hook expires a client can still answer the new occurrence on screen",
    needs: ["deliver", "question", "takeAnswer"],
    applies: (script) => (script.agent.forms.terminal?.sources.hooks?.holdBudgetMs === undefined ? `${script.agent.id} holds no hook for a remote answer` : undefined),
    run: async ({ world, script }) => {
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "ask me");
      const interaction = await script.question!(world, session, "q-1");
      const before = find(world, "phone", session, interaction)!;
      check(before.answerable.includes("client"), "answerable while held");
      const replies = world.hookAnswers.length;
      await world.advance(10 * 60_000);
      equal(
        world.hookAnswers.slice(replies).map((h) => [h.session, h.status, h.body]),
        [[session, 200, undefined]],
        "no decision",
      );
      check(world.diagnostics().includes("hook_hold_expired"), "the question hold expired");
      const after = find(world, "phone", session, interaction)!;
      check(after.occurrence !== before.occurrence && after.state === "pending", "a new occurrence, still pending");
      equal(after.questions, before.questions, "the same questions and options");
      check(after.answerable.includes("client"), "still answerable from a client");
      const q = after.questions![0]!;
      const answers = [{ question: q.id, options: [q.options![1]!.id] }];
      const typed = world.typed(session);
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: before.occurrence, answers }), "stale_request", "old occurrence");
      equal(world.typed(session), typed, "no stale keys");
      const id = phone.send({ method: "interaction/respond", params: { session, interaction, occurrence: after.occurrence, answers } });
      await world.settle();
      check(world.typed(session) !== typed && !phone.answers.has(id), "keys sent, waiting for the dialog");
      await script.takeAnswer!(world, session, interaction);
      check(phone.answers.get(id)?.ok, "the dialog took the answer");
      const settled = find(world, "phone", session, interaction)!;
      equal([settled.state, settled.resolution?.by.route, settled.resolution?.outcome, settled.resolution?.answers], ["resolved", "client", "answered", answers], "the chosen option");
    },
  }),

  define({
    card: "interaction.question@1",
    title: "a question beyond the card's parameters (multiple choice, several questions, free text) is answered at the terminal only",
    needs: ["deliver", "question"],
    run: async (ctx) => {
      const { script } = ctx;
      const declared = script.agent.capabilities?.["interaction.question@1"];
      check(declared !== undefined, "the card is declared");
      // The same agent, declaring single-choice questions only.
      const narrow = defineAgent({
        ...script.agent,
        capabilities: { ...script.agent.capabilities, "interaction.question@1": { ...declared!, params: { multi_select: false, multi_question: false, free_text: false } } },
      });
      const world = ctx.world.another({ adapters: [narrow] });
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "ask me");
      const single = await script.question!(world, session, "q-single");
      const shown = find(world, "phone", session, single)!;
      // An agent whose every question also takes free text ("other") offers none within this card.
      if (!(shown.questions ?? []).some((q) => q.allow_other === true)) {
        check(shown.answerable.includes("client"), "a single-choice question can be answered from a client");
        await phone.call("interaction/respond", { session, interaction: single, occurrence: shown.occurrence, answers: answersFor(shown) });
      } else {
        check(!shown.answerable.includes("client"), "a question that also takes free text is answered at the terminal when free_text is false");
      }
      for (const [id, shape] of [
        ["q-multi", { mode: "multi" as const }],
        ["q-two", { count: 2 }],
        ["q-text", { mode: "text" as const }],
      ] as const) {
        const interaction = await script.question!(world, session, id, shape);
        const card = find(world, "phone", session, interaction)!;
        equal([card.state, card.answerable.includes("client")], ["pending", false], `${id}: shown, but not answerable from a client`);
        equal(await phone.fails("interaction/respond", { session, interaction, occurrence: card.occurrence, answers: answersFor(card) }), "capability_missing", `${id}: a client answer is refused`);
      }
    },
  }),

  define({
    card: "interaction.form@1",
    title: "form values must fit their fields",
    needs: ["deliver", "form"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "fill it");
      const interaction = await script.form!(world, session, "f-1");
      const shown = find(world, "phone", session, interaction)!;
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, values: { count: 2 } }), "invalid_params", "required field missing");
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, values: { name: "x", count: 1.5 } }), "invalid_params", "not an integer");
      // Typed into a form on screen: settled once the form took the keys.
      const answer = await answerThenTake(script, world, phone, session, interaction, { session, interaction, occurrence: shown.occurrence, values: { name: "x", count: 2 } });
      check(answer.ok, `answered: ${JSON.stringify(answer)}`);
      equal((answer as unknown as { value: { resolution: Resolution } }).value.resolution.values, { name: "x", count: 2 }, "values");
    },
  }),

  define({
    card: "interaction.plan_approval@1",
    title: "a plan to approve shows its text; an option that requires_text needs a reason; the first answer wins and is typed as keys",
    needs: ["deliver", "planApproval", "takeAnswer"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      await script.deliver!(world, session, "plan it");
      const interaction = await script.planApproval!(world, session);
      const shown = find(world, "phone", session, interaction)!;
      equal([shown.kind, shown.state], ["plan_approval", "pending"], "a pending plan approval");
      check(shown.answerable.includes("client"), "answerable from a client");
      check((shown.subject?.plan ?? "") !== "", "the plan is in subject.plan");
      const approve = shown.options.find((o) => o.kind.startsWith("allow") && !o.persists && !o.requires_text);
      check(approve !== undefined, `an option that approves: ${JSON.stringify(shown.options)}`);
      for (const feedback of shown.options.filter((o) => o.requires_text)) {
        equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: feedback.id }), "invalid_params", `${feedback.id} without a reason`);
      }
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: "old", option: approve.id }), "stale_request", "stale occurrence");
      equal(find(world, "phone", session, interaction)?.state, "pending", "still pending");
      const typed = world.typed(session);
      const first = phone.send({ method: "interaction/respond", params: { session, interaction, occurrence: shown.occurrence, option: approve.id } });
      const second = tablet.send({ method: "interaction/respond", params: { session, interaction, occurrence: shown.occurrence, option: approve.id } });
      await world.settle();
      const b = tablet.answers.get(second);
      check(b !== undefined && !b.ok && (b.error.data?.name === "interaction_resolving" || b.error.data?.name === "already_resolved"), `the second one is told: ${JSON.stringify(b)}`);
      check(world.typed(session) !== typed, "the answer was typed");
      await script.takeAnswer!(world, session, interaction);
      const a = phone.answers.get(first);
      check(a?.ok, `the first answer wins: ${JSON.stringify(a)}`);
      const settled = find(world, "tablet", session, interaction)!;
      equal([settled.state, settled.resolution?.outcome, settled.resolution?.by.route, settled.resolution?.option], ["resolved", "allowed", "client", approve.id], "resolved for everyone");
    },
  }),

  define({
    card: "interaction.dialog@1",
    title: "a dialog on the screen is an interaction answered by option: persisting options need allow_persist, the first answer wins and is typed as keys",
    needs: ["dialog", "takeAnswer"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      const tablet = await world.connect("tablet");
      await phone.subscribe(session);
      await tablet.subscribe(session);
      const interaction = await script.dialog!(world, session);
      const shown = find(world, "phone", session, interaction)!;
      equal([shown.kind, shown.state], ["dialog", "pending"], "a pending dialog");
      check(shown.answerable.includes("client") && shown.answerable.includes("terminal"), `answerable from a client and the terminal: ${JSON.stringify(shown.answerable)}`);
      for (const persisting of shown.options.filter((o) => o.persists)) {
        equal(
          await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: persisting.id }),
          "persist_not_confirmed",
          `${persisting.id} writes configuration`,
        );
      }
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: shown.occurrence, option: "no-such-option" }), "invalid_params", "not an option");
      const choice = shown.options.find((o) => !o.persists && !o.requires_text);
      check(choice !== undefined, `an option to choose: ${JSON.stringify(shown.options)}`);
      equal(await phone.fails("interaction/respond", { session, interaction, occurrence: "old", option: choice!.id }), "stale_request", "stale occurrence");
      equal(find(world, "phone", session, interaction)?.state, "pending", "still pending");
      const typed = world.typed(session);
      const first = phone.send({ method: "interaction/respond", params: { session, interaction, occurrence: shown.occurrence, option: choice!.id } });
      const second = tablet.send({ method: "interaction/respond", params: { session, interaction, occurrence: shown.occurrence, option: choice!.id } });
      await world.settle();
      const b = tablet.answers.get(second);
      check(b !== undefined && !b.ok && (b.error.data?.name === "interaction_resolving" || b.error.data?.name === "already_resolved"), `the second one is told: ${JSON.stringify(b)}`);
      check(world.typed(session) !== typed, "the answer was typed");
      await script.takeAnswer!(world, session, interaction);
      const a = phone.answers.get(first);
      check(a?.ok, `the first answer wins: ${JSON.stringify(a)}`);
      const settled = find(world, "tablet", session, interaction)!;
      equal([settled.state, settled.resolution?.by.route, settled.resolution?.option], ["resolved", "client", choice!.id], "resolved for everyone");
    },
  }),

  define({
    card: "protocol",
    title: "an interaction that is over never goes back to pending",
    needs: ["deliver", "permission", "answerAtTerminal"],
    run: async (ctx) => {
      const { world, script } = ctx;
      const session = await script.start(world);
      const phone = await world.connect("phone");
      await phone.subscribe(session);
      await script.deliver!(world, session, "do it");
      const { interaction } = await script.permission!(world, session, "rm");
      await script.answerAtTerminal!(world, session, interaction, "allow");
      // The agent says the same thing again: nothing changes.
      await script.answerAtTerminal!(world, session, interaction, "allow");
      equal(find(world, "phone", session, interaction)?.state, "resolved", "still resolved");
    },
  }),
];
