import { BackgroundStopParamsSchema, type BackgroundTask, knownEvent, knownItemBody, MAX_ENDED_TASKS, type SessionSnapshot, type SessionState } from "@agent-bridge/protocol";

import { type CapabilityCase, type CaseContext, check, define, equal } from "./case.js";

/** Each scenario starts in a fresh session. A declaration without its recorded stimulus must fail. */
async function observe({ world, script }: CaseContext, scenario: string) {
  check(script.background, `missing recording for ${scenario}`);
  const session = await script.start(world);
  const client = world.clients.get("phone") ?? (await world.connect("phone"));
  await client.subscribe(session);
  const advance = script.background;
  await advance(world, session, scenario, "start");
  const snapshot = () => client.snapshot(session);
  const states = (): SessionState[] =>
    world.notices.flatMap((notice) => {
      if (notice.kind !== "event" || notice.session !== session) return [];
      const event = knownEvent(notice.event);
      return event?.type === "session_updated" && event.patch.state ? [event.patch.state] : [];
    });
  return { session, client, snapshot, states, finish: (text?: string) => advance(world, session, scenario, "finish", text) };
}

function deliveries(snapshot: SessionSnapshot) {
  return snapshot.items.flatMap((item) => {
    const body = knownItemBody(item.body);
    if (body?.type !== "background_event") return [];
    check(!item.hidden && item.parent === undefined && item.actor.kind === "system", "notification must be visible at the root");
    check(body.text.length > 0, "empty notification");
    return [{ item, body }];
  });
}

function recent(states: SessionState[], id: string) {
  const task = states.flatMap((s) => s.background?.ended ?? []).find((task) => task.id === id);
  check(task, `no terminal observation for ${id}`);
  return task;
}

export const backgroundCases: readonly CapabilityCase[] = [
  define({
    card: "status.background@1",
    title: "parallel commands keep their identities from launch to completion",
    async run(ctx) {
      const run = await observe(ctx, "background-multiple");
      const state = run.snapshot().session.state.background;
      const tasks = state?.tasks?.filter((t) => t.kind === "shell" && !t.parent) ?? [];
      equal(tasks.length, 2, "two top-level commands");
      equal(new Set(tasks.map((t) => t.id)).size, 2, "distinct task ids");
      equal(state?.count, 2, "top-level count");
      await run.finish();
      const states = run.states();
      for (const task of tasks) {
        const start = run.snapshot().items.find((i) => i.id === task.tool_call);
        check(start && knownItemBody(start.body)?.type === "tool_call", "task missing its launch item");
        const end = recent(states, task.id);
        equal(end.status, "completed", "successful completion");
        equal(end.tool_call, task.tool_call, "same launch item");
        equal(end.exit_code, 0, "exit code");
      }
      check(!run.snapshot().session.state.background?.tasks?.some((t) => tasks.some((start) => start.id === t.id)), "completed command still active");
      for (const { background } of states) {
        if (!background) continue;
        const ended = background.ended ?? [];
        check(ended.length <= MAX_ENDED_TASKS, "unbounded ended list");
        check(new Set(ended.map((t) => t.id)).size === ended.length, "duplicate completion");
        for (const t of ended) check(!background.tasks?.some((a) => a.id === t.id), "both active and ended");
        const times = ended.flatMap((t) => (t.ended_at ? [Date.parse(t.ended_at)] : []));
        check(
          times.every((time, i) => !i || time <= times[i - 1]!),
          "completions out of order",
        );
      }
    },
  }),
  define({
    card: "item.subagent@1",
    title: "the child index keeps the immediate parent and survives history filtering",
    async run(ctx) {
      const run = await observe(ctx, "subagent-nested");
      await run.finish();
      const reader = await ctx.world.connect("index");
      const page = await reader.subscribe(run.session, { tail_turns: 0 });
      const children = page.session.state.subagents ?? [];
      const roots = new Set(children.filter((c) => c.parent === undefined).map((c) => c.id));
      const child = children.find((c) => c.parent !== undefined && roots.has(c.parent));
      const parent = children.find((c) => c.id === child?.parent);
      check(child?.name && parent?.name, "missing the direct parent or nested child");
      if (parent.depth !== undefined) equal(parent.depth, 1, "parent depth");
      if (child.depth !== undefined) equal(child.depth, 2, "nested child depth");
      equal(new Set(children.map((c) => c.id)).size, children.length, "one entry per id");
      let outer: string | undefined;
      for (const c of [parent, child]) {
        const launch = run.snapshot().items.find((i) => {
          const body = knownItemBody(i.body);
          return body?.type === "tool_call" && body.subagent?.id === c.id;
        });
        check(launch && run.snapshot().items.some((i) => i.parent === launch.id), "missing child item chain");
        equal(launch.parent, outer, "immediate parent launch");
        outer = launch.id;
        check(
          run.states().some((s) => s.subagents?.some((a) => a.id === c.id && a.status === "running")),
          "no running child",
        );
        equal(c.status, "completed", "child completed");
      }
    },
  }),
  define({
    card: "session.background_wake@1",
    title: "idle delivery creates a system turn linked to the visible event",
    async run(ctx) {
      const run = await observe(ctx, "background-wake");
      const before = run.snapshot().turns.length;
      await run.finish();
      const after = run.snapshot();
      equal(after.turns.length, before + 1, "one wake turn");
      const turn = after.turns.at(-1)!;
      equal(turn.initiator.kind, "system", "wake initiator");
      const wake = turn.wake;
      check(wake, "missing turn wake");
      const event = deliveries(after).find(({ item }) => item.turn === turn.id && (wake.event === undefined || item.id === wake.event));
      check(event, "no visible wake event");
      equal(event.body.kind, wake.kind, "same wake kind");
      if (event.body.task !== undefined && wake.task !== undefined) equal(event.body.task, wake.task, "same originating task");
    },
  }),
  define({
    card: "session.background_wake@1",
    title: "a notification during a foreground turn stays in that turn",
    applies: (script) => (script.midTurnDelivery ? undefined : "the agent delivers notifications only between turns"),
    async run(ctx) {
      const run = await observe(ctx, "background-wake-mid-turn");
      const turns = run.snapshot().turns;
      const active = turns.at(-1);
      check(active?.status === "running" && !active.wake, "no foreground turn");
      await run.finish();
      const after = run.snapshot();
      equal(after.turns.length, turns.length, "no new turn");
      const current = after.turns.at(-1)!;
      equal(current.id, active.id, "same turn");
      equal(current.initiator, active.initiator, "same initiator");
      check(!current.wake && deliveries(after).some(({ item }) => item.turn === active.id), "mid-turn event mistaken for a wake");
    },
  }),
  define({
    card: "item.monitor@1",
    title: "numbered stream deliveries update one monitor before expiry",
    async run(ctx) {
      const run = await observe(ctx, "monitor-expire");
      const monitor = run.snapshot().session.state.background?.tasks?.find((t) => t.kind === "monitor");
      check(monitor, "missing active monitor");
      await run.finish();
      const events = deliveries(run.snapshot()).filter(({ body }) => body.kind === "monitor" && body.task === monitor.id && body.seq !== undefined);
      check(events.length >= 2, "expected successive stream events");
      equal(
        events.map(({ body }) => body.seq),
        events.map((_, i) => i + 1),
        "per-monitor sequence",
      );
      const end = recent(run.states(), monitor.id);
      equal(end.status, "completed", "expiry");
      equal(end.events, events.length, "delivery count");
      equal(end.last_event_text, events.at(-1)!.body.text, "last delivery");
      check(end.last_event_at, "missing delivery timestamp");
    },
  }),
  ...(["once", "cron"] as const).map((mode) =>
    define({
      card: "item.schedule@1",
      title: mode === "once" ? "a timer delivers its prompt once and ends" : "a recurring schedule retains its expression until cancelled",
      async run(ctx) {
        const run = await observe(ctx, mode === "once" ? "schedule-timer" : "schedule-cron");
        const task = run.snapshot().session.state.background?.tasks?.find((t) => t.kind === "schedule");
        check(task?.prompt && task.mode === mode, "missing schedule mode or prompt");
        if (mode === "cron") check(task.cron, "missing cron expression");
        check(task.events === undefined && task.last_event_at === undefined && task.expires_at === undefined, "monitor data on a schedule");
        await run.finish();
        const end = recent(run.states(), task.id);
        equal(end.status, mode === "once" ? "completed" : "cancelled", "schedule outcome");
        if (mode === "once") {
          const events = deliveries(run.snapshot()).filter(({ body }) => body.kind === "schedule" && body.task === task.id);
          equal(events.length, 1, "one delivery");
          check(events[0]!.body.text.includes(task.prompt), "missing delivered prompt");
        }
      },
    }),
  ),
  define({
    card: "session.agent_message@1",
    title: "a directed message reaches the selected child without entering the parent queue",
    async run(ctx) {
      const run = await observe(ctx, "subagent-message");
      const before = run.snapshot();
      const child = before.session.state.subagents?.find((a) => a.status === "running");
      check(child, "missing message target");
      const params = before.session.capabilities["session.agent_message@1"];
      const message = { session: run.session, agent: child.id, text: 'Report the result as "ready".' };
      if (params?.while_running === "reject") {
        equal(await run.client.fails("session/agent_message", message), "not_idle", "busy child");
        return;
      }
      const response = run.client.send({ method: "session/agent_message", params: message });
      await ctx.world.settle();
      await run.finish(message.text);
      equal(run.client.answers.get(response), { ok: true, value: { state: "queued" } }, "child queue receipt");
      const after = run.snapshot();
      equal(after.inputs, before.inputs, "parent queue");
      equal(after.turns.filter((t) => t.initiator.kind === "user").length, before.turns.filter((t) => t.initiator.kind === "user").length, "parent prompts");
      const launch = after.items.find((i) => {
        const body = knownItemBody(i.body);
        return body?.type === "tool_call" && body.subagent?.id === child.id;
      });
      check(
        launch &&
          after.items.some((i) => {
            const body = knownItemBody(i.body);
            return i.parent === launch.id && body?.type === "user_message" && body.text === message.text;
          }),
        "message absent from targeted child",
      );
    },
  }),
  define({
    card: "session.background_stop@1",
    title: "the requested stop affects exactly the advertised targets",
    async run(ctx) {
      const { per_task, stop_all } = BackgroundStopParamsSchema.parse(ctx.script.agent.capabilities?.["session.background_stop@1"]?.params);
      const scenarios = { shell: "background-stop", subagent: "subagent-stop", monitor: "monitor-stop", schedule: "schedule-cancel" };
      check(per_task.length || stop_all, "no stop scope");
      for (const kind of [...per_task, ...(stop_all ? ["all" as const] : [])]) {
        const run = await observe(ctx, kind === "all" ? "background-stop-all" : scenarios[kind]);
        const state = run.snapshot().session.state;
        const active = state.background?.tasks ?? [];
        const targets: string[] = [];
        if (kind === "all") {
          targets.push(...active.filter((t) => t.kind === "shell").map((t) => t.id));
          check(targets.length >= 2, "bulk stop needs multiple commands");
        } else {
          // The recordings select the last launch, leaving an earlier sibling running.
          const target = active.filter((t) => t.kind === kind && t.stoppable).at(-1)?.id ?? (kind === "subagent" ? state.subagents?.find((c) => c.status === "running")?.id : undefined);
          check(target, "missing individually stoppable target");
          targets.push(target);
        }
        const result = run.client.send({ method: "session/background_stop", params: kind === "all" ? { session: run.session, all: true } : { session: run.session, task: targets[0]! } });
        await ctx.world.settle();
        await run.finish();
        equal(run.client.answers.get(result), { ok: true, value: {} }, "stop accepted");
        const states = run.states();
        const cancelled = (t: BackgroundTask) => t.status === "cancelled";
        for (const id of targets) {
          check(
            states.some((s) => s.background?.ended?.some((t) => t.id === id && cancelled(t)) || s.subagents?.some((c) => c.id === id && c.status === "cancelled")),
            "target not cancelled",
          );
        }
        for (const other of active.filter((t) => !targets.includes(t.id))) {
          check(!states.some((s) => s.background?.ended?.some((t) => t.id === other.id && cancelled(t))), "stop widened to another task");
        }
      }
    },
  }),
];
