"""Process groups on desktop (components §6 “Process group”): the tool calls and thinking between two commentaries
draw as one line that is built only when opened, leads with the running turn's latest step (or its thinking between
two steps, with no Working row below), shows a failed latest step's reason only while it is latest, never grows past
the column (the counts give way, what happens now keeps its place; opened, it is the counts of every step and what
happens now is the list's last line) and never carries a red dot. Thinking shows inside its group by what the agent
reports: a summary at once, full thinking on a tap, thinking without text as its length."""

from desktop_background import click
from desktop_error_place import LIVE_INIT
from harness import still

SEED = """async (items) => {
  const { live, feeds } = await import('/src/data/live.ts');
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
  const feed = feeds.of('h-err/s-pg');
  const src = { decoder: 'codex', decoder_version: '0.177.4', channel: 'transcript' };
  const item = (id, pos, body, actor = 'agent') => ({ id, turn: 't-1', pos, rev: 1, actor: { kind: actor }, created_at: ts, final: true, fallback: '', body, source: src });
  const tool = (id, pos, title, kind, status, extra = {}) => item(id, pos, { type: 'tool_call', call_id: id, name: kind, title, kind, status, input: {}, ...extra }, 'tool');
  const built = items.map(([kind, ...args], i) => {
    const pos = i + 2;
    if (kind === 'note') return item(args[0], pos, { type: 'agent_message', text: args[1], phase: 'commentary' });
    if (kind === 'think') return item(args[0], pos, { type: 'reasoning', ...(args[1] ? { text: args[1] } : { redacted: true }), summary: args[2] !== 'full', duration_ms: 3000 });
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


FITS = """(el) => el.scrollWidth <= el.clientWidth + 1"""
# The width of “· …” in the counts' own type.
DOT_ELLIPSIS = """(el) => {
  const probe = document.createElement('span');
  probe.textContent = '· …';
  probe.style.position = 'absolute';
  probe.style.whiteSpace = 'nowrap';
  el.parentElement.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}"""


async def narrow_line(browser, base):
    ctx = await browser.new_context(viewport={"width": 560, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(LIVE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        done = [*STEPS[:3], ["tool", "t-2", "bun test", "execute", "completed"]]
        running = [*done, ["tool", "t-3", "bun test desktop/test/layout.test.ts", "execute", "running"]]
        await seed(pg, running)
        main = pg.locator("main")
        line = main.locator("[data-group]")
        step, counts = line.locator(".shimmer"), line.locator("[data-group-counts]")
        # Narrow, what happens now keeps its place and the counts give way; the line stays inside the column.
        assert "正在运行 bun test desktop/test/layout.test.ts" in await step.inner_text()
        assert await step.evaluate(FITS), await step.evaluate("(el) => [el.scrollWidth, el.clientWidth]")
        assert not await counts.evaluate(FITS), await counts.evaluate("(el) => [el.scrollWidth, el.clientWidth]")
        box, column = await line.bounding_box(), await main.locator("[data-turn]").bounding_box()
        assert box["x"] + box["width"] <= column["x"] + column["width"] + 1, (box, column)

        # A step wider than the line truncates itself and still leaves the counts room for “· …”.
        await seed(pg, [*done, ["tool", "t-3", "python3 -I - <<'PY' " + "import re; " * 40, "execute", "running"]])
        assert not await step.evaluate(FITS)
        floor = await counts.evaluate(DOT_ELLIPSIS)
        assert await counts.evaluate("(el) => el.clientWidth") >= floor - 1, (await counts.evaluate("(el) => el.clientWidth"), floor)
        box = await line.bounding_box()
        assert box["x"] + box["width"] <= column["x"] + column["width"] + 1, (box, column)
        await seed(pg, running)

        # Opened, the line is the counts of every step and the running step is the list's last line.
        await click(pg, "main [data-group]")
        await still(pg)
        assert await line.inner_text() == "读取 1 个文件，运行 2 条命令，思考 1 次", await line.inner_text()
        assert await line.locator(".shimmer, [data-group-counts]").count() == 0
        last = main.locator("[data-group-steps] > *").last
        assert await last.locator("[data-running]").count() + (1 if await last.get_attribute("data-running") == "" else 0) == 1

        # Between two steps, opened: Thinking is the list's last line, not a Working row; closed, it leads the line again.
        await seed(pg, [*done, ["tool", "t-3", "bun test desktop/test/layout.test.ts", "execute", "completed"]])
        assert await line.inner_text() == "读取 1 个文件，运行 2 条命令，思考 1 次", await line.inner_text()
        assert await main.locator("[data-group-steps] > *").last.get_attribute("data-group-gap") == ""
        assert (await main.locator("[data-group-gap]").inner_text()).strip() == "正在思考"
        assert await main.locator("[data-working]").count() == 0
        await click(pg, "main [data-group]")
        await still(pg)
        assert (await line.inner_text()).startswith("正在思考") and await main.locator("[data-group-gap]").count() == 0
        # With room, the counts are whole.
        await pg.set_viewport_size({"width": 1280, "height": 840})
        await seed(pg, running)
        assert await counts.evaluate(FITS) and await step.evaluate(FITS)
        assert pg.errors == [], pg.errors
    finally:
        await ctx.close()


# The row is a button, sits in one or holds one (or an arrow), or takes the keyboard focus.
TAPPABLE = "(el) => el.tabIndex >= 0 || el.closest('button') !== null || el.querySelector('button, svg') !== null"


async def thinking_kinds(browser, base):
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(LIVE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        steps = [
            ["tool", "t-1", "Read a.ts", "read", "completed"],
            ["note", "c-1", "Checking the tests."],
            ["think", "r-1", "Reading `b.ts` next"],
            ["think", "r-2", "Weighing two ways", "full"],
            ["think", "r-3", None],
            ["tool", "t-2", "Read b.ts", "read", "completed"],
        ]
        await seed(pg, steps, done=True)
        await click(pg, "main [data-took]")
        await still(pg)
        main = pg.locator("main")
        lines = main.locator("[data-group]")

        # Only the body text stands on its own; closed, the group shows none of the thinking.
        assert await main.locator("[data-commentary]").count() == 1
        assert [t.strip() for t in await lines.all_inner_texts()] == ["读取 1 个文件", "读取 1 个文件，思考 3 次"], await lines.all_inner_texts()
        assert await main.locator("[data-think]").count() == 0

        await click(pg, "main [data-group] >> nth=1")
        await still(pg)
        rows = main.locator("[data-group-steps] [data-think]")
        assert await rows.count() == 3
        summary, full, empty = rows.nth(0), rows.nth(1), rows.nth(2)
        # The summary reads at once, with nothing to tap.
        assert (await summary.inner_text()).strip() == "Reading b.ts next" and await summary.is_visible()
        assert await summary.evaluate(TAPPABLE) is False
        # Full thinking waits for its own tap.
        assert (await full.inner_text()).strip() == "已思考 3.0 秒", await full.inner_text()
        assert await full.evaluate(TAPPABLE) is True and await full.get_attribute("aria-expanded") == "false"
        assert await main.get_by_text("Weighing two ways").count() == 0
        await full.click()
        await still(pg)
        assert await full.get_attribute("aria-expanded") == "true" and await main.get_by_text("Weighing two ways").is_visible()
        # Without text there is only the length.
        assert (await empty.inner_text()).strip() == "已思考 3.0 秒" and await empty.evaluate(TAPPABLE) is False
        assert pg.errors == [], pg.errors
    finally:
        await ctx.close()


CASES = {
    "D206": ("process groups: lazy rows, the running line leading with the latest step or Thinking between steps with no Working row, inside the column, failure shown only while latest, counts once the turn ends", process_groups),
    "D217": ("a narrow running group line keeps what happens now whole and truncates the counts, never below “· …”; opened, it shows every count and what happens now is the list's last line", narrow_line),
    "D223": ("thinking follows one rule: only body text splits process groups; in an open group a summary's text shows with nothing to tap, full thinking opens on its own tap, thinking without text is only its length", thinking_kinds),
}
