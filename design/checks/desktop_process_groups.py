"""Process groups on desktop (components §6 “Process group”): the tool calls and thinking between two commentaries
draw as one line that is built only when opened, leads with the running turn's latest step (or its thinking between
two steps, with no Working row below), shows a failed latest step's reason only while it is latest, never grows past
the column and never carries a red dot."""

from desktop_background import click
from desktop_error_place import LIVE_INIT
from harness import still

SEED = """async (items) => {
  const { live, feed } = await import('/src/data/live.ts');
  const { useStore } = await import('/src/store.ts');
  if (!live.store.getState().domains['h-err']) await live.refresh();
  const ts = '2026-12-18T10:00:00Z';
  const state = { presence: 'live', activity: 'working', since: ts, fresh: true };
  const domain = live.store.getState().domains['h-err'];
  const summary = {
    id: 's-pg', title: 'Process group check', agent: { id: 'codex', name: 'Codex', support: 'supported' },
    workspace: { id: 'ws-1', name: 'cove', branch: 'main' }, created_at: ts, updated_at: ts, last_activity_at: ts,
    state, pending_interactions: 0,
  };
  live.store.setState({
    domains: {
      ...live.store.getState().domains,
      'h-err': {
        ...domain, ready: true, loaded: true,
        data: {
          ...domain.data,
          cursors: { sessions: 'c1', devices: 'c1' },
          devices: { 'd-1': { id: 'd-1', name: 'Mac mini', platform: 'macos', is_hub: true, online: true, local: true, version: 1, clients: [],
            node: { host_id: 'host-1', version: '0.2.0', online: true, last_seen_at: ts, agents: [] } } },
          workspaces: { 'ws-1': { id: 'ws-1', device: 'd-1', kind: 'git', name: 'cove', path: '/tmp/cove', position: 0,
            repo: { name: 'cove', identity: 'git:cove' },
            worktrees: [{ id: 'wt-1', name: 'cove', path: '/tmp/cove', branch: 'main', main: true, live_sessions: 1 }] } },
          sessions: { 's-pg': { device: 'd-1', created_by: { kind: 'device', device: 'd-1', client: 'c1' }, opened_at: ts,
            worktree: { id: 'wt-1', path: '/tmp/cove', branch: 'main' }, summary } },
        },
      },
    },
  });
  useStore.getState().openSession('h-err/s-pg');
  const src = { decoder: 'codex', decoder_version: '0.177.4', channel: 'transcript' };
  const item = (id, pos, body, actor = 'agent') => ({ id, turn: 't-1', pos, rev: 1, actor: { kind: actor }, created_at: ts, final: true, fallback: '', body, source: src });
  const tool = (id, pos, title, kind, status, extra = {}) => item(id, pos, { type: 'tool_call', call_id: id, name: kind, title, kind, status, input: {}, ...extra }, 'tool');
  const built = items.map(([kind, ...args], i) => {
    const pos = i + 2;
    if (kind === 'note') return item(args[0], pos, { type: 'agent_message', text: args[1], phase: 'commentary' });
    if (kind === 'think') return item(args[0], pos, { type: 'reasoning', text: args[1], summary: true, duration_ms: 3000 });
    const path = '/tmp/cove/' + args[1].split(' ').at(-1);
    const extra = args[2] === 'read' ? { locations: [{ path: { path } }] } : { content: [{ type: 'command', command: args[1], output: { text: '' } }] };
    return tool(args[0], pos, args[1], args[2], args[3], { ...extra, ...(args[4] ?? {}) });
  });
  const done = items.done === true;
  feed.store.setState({
    open: { hubId: 'h-err', id: 's-pg' }, phase: 'live', error: undefined,
    snapshot: {
      session: { id: 's-pg', title: 'Process group check', agent: { id: 'codex', name: 'Codex' }, host: { id: 'd-1', name: 'Mac mini' },
        workspace: { id: 'ws-1', name: 'cove', path: '/tmp/cove', branch: 'main' }, created_at: ts, last_activity_at: ts,
        state: done ? { ...state, activity: 'idle' } : state, capabilities: { 'session.prompt@1': {} } },
      cursor: { epoch: 1, seq: 10 }, has_more_before: false, interactions: [], inputs: [],
      turns: [{ id: 't-1', pos: 1, initiator: { kind: 'user' }, status: done ? 'completed' : 'running', started_at: ts, ...(done ? { ended_at: '2026-12-18T10:00:40Z' } : {}) }],
      items: [item('u-1', 1, { type: 'user_message', text: 'run the checks', origin: 'client' }, 'user'), ...built],
    },
  });
}"""

STEPS = [
    ["note", "c-1", "Checking the tests."],
    ["think", "r-1", "Plan the run"],
    ["tool", "t-1", "Read a.ts", "read", "completed"],
    ["tool", "t-2", "bun test", "execute", "failed"],
]


async def seed(pg, steps, done=False):
    await pg.evaluate(f"(steps) => ({SEED})(Object.assign(steps, {{ done: {'true' if done else 'false'} }}))", steps)
    await still(pg)


async def process_groups(browser, base):
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(LIVE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        failed = [*STEPS[:3], [*STEPS[3], {"error": "command not found\nmore"}]]
        await seed(pg, failed)

        main = pg.locator("main")
        line = main.locator("[data-group]")
        assert await line.count() == 1
        # The running turn's latest step leads: its failure shows only there, with the steps before it counted.
        text = await line.inner_text()
        assert "bun test 失败：command not found" in text and "读取 1 个文件，思考 1 次" in text, text
        assert await line.locator("[data-group-failure]").count() == 1
        # Closed, the group builds none of its rows.
        assert await main.locator("[data-step], [data-think]").count() == 0
        assert await main.locator("[data-commentary]").count() == 1
        assert await main.locator("[data-working]").count() == 0

        # The next step starts: the failure leaves the line, which now leads with the running read, worded as Working.
        await seed(pg, [*failed, ["tool", "t-3", "Read b.ts", "read", "running"]])
        text = await line.inner_text()
        assert "失败" not in text and "正在读 b.ts" in text and "读取 1 个文件，运行 1 条命令，思考 1 次" in text, text

        # Between steps, while the turn still runs, the line leads with the thinking and counts every finished step;
        # no Working row comes and goes under it.
        await seed(pg, [*failed, ["tool", "t-3", "Read b.ts", "read", "completed"]])
        text = await line.inner_text()
        assert text.startswith("正在思考") and "· 读取 2 个文件，运行 1 条命令，思考 1 次" in text, text
        assert await line.get_attribute("data-current") == "" and await main.locator("[data-working]").count() == 0

        # The first call after a commentary is a group line from the start, and a long command stays inside the column.
        long = "python3 -I - <<'PY' " + "import re; " * 40
        await seed(pg, [*failed, ["tool", "t-3", "Read b.ts", "read", "completed"], ["note", "c-2", "Looking in the binary."], ["tool", "t-4", long, "execute", "running"]])
        lines = main.locator("[data-group]")
        assert await lines.count() == 2 and await main.locator("[data-step]").count() == 0
        latest = lines.nth(1)
        assert (await latest.inner_text()).startswith("正在运行") and await latest.get_attribute("data-current") == ""
        box, column = await latest.bounding_box(), await main.locator("[data-turn]").bounding_box()
        assert box["x"] + box["width"] <= column["x"] + column["width"] + 1, (box, column)
        await seed(pg, [*failed, ["tool", "t-3", "Read b.ts", "read", "running"]])

        # Opening lists the steps in their original order; only the failed call's own row is marked.
        await click(pg, "main [data-group]")
        await still(pg)
        rows = main.locator("[data-group-steps] [data-step], [data-group-steps] [data-think]")
        assert await rows.count() == 4
        assert await main.locator("[data-group-steps] [data-step][data-failed]").count() == 1
        assert await line.locator("[data-bg-dot]").count() == 0

        # Once the turn ends the line is only the counts, inside “Worked for”.
        await seed(pg, [*failed, ["tool", "t-3", "Read b.ts", "read", "completed"]], done=True)
        await click(pg, "main [data-took]")
        await still(pg)
        text = await main.locator("[data-group]").inner_text()
        assert text.startswith("读取 2 个文件，运行 1 条命令，思考 1 次") and "失败" not in text, text
        assert pg.errors == [], pg.errors
    finally:
        await ctx.close()


CASES = {
    "D206": ("process groups: lazy rows, the running line leading with the latest step or Thinking between steps with no Working row, inside the column, failure shown only while latest, counts once the turn ends", process_groups),
}
