"""Session error cards stay inside the turn that failed; tail cards appear only as a fallback (states.md §1)."""

from desktop_background import PANEL, click, sample, snapshot
from harness import still

QUOTA = "You've hit your limit · resets 5pm (UTC)"
EXIT_MSG = "process exited with status 1"
SUB_MSG = "subagent rate limit reached"

LIVE_INIT = """window.cove = {
  os: 'darwin',
  windowAction() {},
  moveZoom() {},
  setNavigation() {},
  setLaunchAtLogin: async () => {},
  onOpenUrl: () => () => {},
  onOpenNotice: () => () => {},
  onCommand: () => () => {},
  onIdle: () => () => {},
  onAccentColor: (h) => { h(null); return () => {}; },
  pathForFile: () => '',
  update: {
    onState: (h) => { h({ kind: 'none', required: false }); return () => {}; },
    check: async () => ({ kind: 'none', required: false }),
    dismissPairing: async () => {},
    start: async () => {},
    install: async () => {},
  },
  hub: {
    list: async () => [{
      hub_id: 'h-err',
      name: 'Studio',
      addrs: ['127.0.0.1:47600'],
      fingerprint: 'AA',
      signed_in: true,
      credential_unreadable: false,
      state: { kind: 'connected', link: 1 },
    }],
    pair: async () => ({ ok: false, error: { name: 'unreachable' } }),
    leave: async () => ({ ok: true, value: { revoked: true } }),
    uploadFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    downloadFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    saveFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    previewFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    fileApps: async () => null,
    openFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    cancelFile: () => {},
    open() {},
    close() {},
    send() {},
    setAddrs() {},
    setPush() {},
    closing() {},
    drop() {},
    onFrame: () => () => {},
    onState: () => () => {},
  },
};"""


async def connected_feed_errors(browser, base):
    """Real connected-feed hub path: summary-only tail card, then inline errors in normal and slash command turns."""
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(LIVE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        await pg.evaluate(
            f"""async () => {{
              const {{ live, feeds }} = await import('/src/data/live.ts');
              const {{ useStore }} = await import('/src/store.ts');
              const ts = '2026-12-05T10:25:00Z';
              const domain = live.store.getState().domains['h-err'];
              live.store.setState({{
                domains: {{
                  'h-err': {{
                    ...domain,
                    ready: true,
                    loaded: true,
                    data: {{
                      ...domain.data,
                      cursors: {{ sessions: 'c1', devices: 'c1' }},
                      devices: {{
                        d1: {{
                          id: 'd1', name: 'Mac mini', platform: 'macos', is_hub: true, online: true, local: true, version: 1, clients: [],
                          node: {{ host_id: 'host-1', version: '0.2.0', online: true, last_seen_at: ts, agents: [] }},
                        }},
                      }},
                      workspaces: {{
                        w1: {{
                          id: 'w1', device: 'd1', kind: 'git', name: 'harbor', path: '/code/harbor', position: 0,
                          repo: {{ name: 'harbor', identity: 'git:harbor' }},
                          worktrees: [{{ id: 'wt1', name: 'harbor', path: '/code/harbor', branch: 'main', main: true, live_sessions: 1 }}],
                        }},
                      }},
                      sessions: {{
                        's-err': {{
                          device: 'd1',
                          created_by: {{ kind: 'device', device: 'd1', client: 'c1' }},
                          worktree: {{ id: 'wt1', path: '/code/harbor', branch: 'main' }},
                          opened_at: ts,
                          summary: {{
                            id: 's-err',
                            agent: {{ id: 'claude-code', name: 'Claude Code', support: 'supported' }},
                            workspace: {{ id: 'w1', name: 'harbor', branch: 'main' }},
                            title: 'Summary only error',
                            state: {{ presence: 'live', activity: 'idle', since: ts, fresh: true, error: {{ name: 'usage_limit', message: {QUOTA!r} }} }},
                            pending_interactions: 0,
                            created_at: ts,
                            updated_at: ts,
                            last_activity_at: ts,
                          }},
                        }},
                      }},
                    }},
                  }},
                }},
              }});
              useStore.getState().openSession('h-err/s-err');
              const feed = feeds.of('h-err/s-err');
              feed.store.setState({{ open: {{ hubId: 'h-err', id: 's-err' }}, snapshot: undefined, phase: 'loading', error: undefined }});
            }}"""
        )
        await still(pg)
        # Before any subscription snapshot arrives, useSummaryError shows one tail card and no loading/error notice.
        assert await pg.locator("main [data-error-card]").count() == 1
        assert await pg.locator("main [data-turn] [data-error-card]").count() == 0
        assert await pg.locator("main .conversation-error [data-error-card]").count() == 1
        assert await pg.locator('main [role="status"]').count() == 0
        await click(pg, "main .conversation-error [data-error-card] button[aria-expanded]")
        summary_detail = await pg.locator("main .conversation-error [data-error-detail]").inner_text()
        assert summary_detail.splitlines() == ["usage_limit", QUOTA], summary_detail

        async def push_live_turn(case_id: str, prompt: str, follow_up: bool = False):
            await pg.evaluate(
                """async ([caseId, prompt, quota, followUp]) => {
                  const { live, feeds } = await import('/src/data/live.ts');
                  const ts = '2026-12-05T10:25:00Z';
                  const ts2 = '2026-12-05T10:26:00Z';
                  const src = { decoder: 'claude-code', decoder_version: '1.3.9', channel: 'transcript' };
                  const state = followUp
                    ? { presence: 'live', activity: 'working', since: ts2, fresh: true }
                    : { presence: 'live', activity: 'idle', since: ts, fresh: true, error: { name: 'usage_limit', message: quota } };
                  const domain = live.store.getState().domains['h-err'];
                  const sess = domain.data.sessions['s-err'];
                  live.store.setState({
                    domains: {
                      ...live.store.getState().domains,
                      'h-err': {
                        ...domain,
                        data: {
                          ...domain.data,
                          sessions: {
                            ...domain.data.sessions,
                            's-err': { ...sess, summary: { ...sess.summary, state } },
                          },
                        },
                      },
                    },
                  });
                  const turns = [{ id: `t-${caseId}`, pos: 1, initiator: { kind: 'user' }, status: 'failed', started_at: ts, ended_at: ts }];
                  const items = [
                    { id: `u-${caseId}`, turn: `t-${caseId}`, pos: 1, rev: 1, actor: { kind: 'user' }, created_at: ts, final: true, fallback: prompt, body: { type: 'user_message', text: prompt, origin: 'client' }, source: src },
                    { id: `e-${caseId}`, turn: `t-${caseId}`, pos: 2, rev: 1, actor: { kind: 'system' }, created_at: ts, final: true, fallback: quota, body: { type: 'error', name: 'usage_limit', message: quota }, source: src },
                  ];
                  if (followUp) {
                    turns.push({ id: `t-${caseId}-next`, pos: 2, initiator: { kind: 'user' }, status: 'running', started_at: ts2 });
                    items.push({ id: `u-${caseId}-next`, turn: `t-${caseId}-next`, pos: 3, rev: 1, actor: { kind: 'user' }, created_at: ts2, final: true, fallback: 'follow up', body: { type: 'user_message', text: 'follow up', origin: 'client' }, source: src });
                  }
                  feeds.of('h-err/s-err').store.setState({
                    phase: 'live',
                    snapshot: {
                      cursor: { epoch: 1, seq: followUp ? 3 : 2 },
                      has_more_before: false,
                      interactions: [],
                      inputs: [],
                      turns,
                      items,
                      session: {
                        id: 's-err',
                        agent: { id: 'claude-code', name: 'Claude Code', support: 'supported' },
                        source: 'terminal',
                        title: 'Summary only error',
                        title_source: 'auto',
                        origin: { kind: 'new' },
                        state,
                        capabilities: { 'session.prompt@1': {} },
                        created_at: ts,
                        updated_at: followUp ? ts2 : ts,
                        last_activity_at: followUp ? ts2 : ts,
                      },
                    },
                  });
                }""",
                [case_id, prompt, QUOTA, follow_up],
            )
            await still(pg)

        # Once the subscribed snapshot arrives, normal messages and slash commands render one inline error card
        # below the prompt or command line, hide the tail card, and keep it in history after the next message clears state.error.
        for case_id, prompt, command in (
            ("normal", "check", None),
            ("compact", "/compact", "compact"),
            ("clear", "/clear", "clear"),
            ("goal", "/goal test", "goal"),
        ):
            await push_live_turn(case_id, prompt)
            assert await pg.locator("main [data-error-card]").count() == 1, prompt
            assert await pg.locator('main [data-turn="0"] [data-error-card]').count() == 1, prompt
            assert await pg.locator("main .conversation-error [data-error-card]").count() == 0, prompt
            assert await pg.locator('main [data-turn="0"] [data-copy-reply]').count() == 0, prompt
            assert await pg.locator('main [data-turn="0"] [data-error-card] button').count() == 1, prompt
            body_text = await pg.evaluate("document.body.innerText")
            assert "usage_limit" not in body_text and QUOTA in body_text, prompt
            if command:
                assert await pg.locator(f'main [data-turn="0"] [data-command="{command}"]').count() == 1, prompt
                assert await pg.locator('main [data-turn="0"] [data-prompt]').count() == 0, prompt
                header_sel = f'main [data-turn="0"] [data-command="{command}"]'
            else:
                assert await pg.locator('main [data-turn="0"] [data-prompt]').count() == 1, prompt
                assert await pg.locator('main [data-turn="0"] [data-command]').count() == 0, prompt
                header_sel = 'main [data-turn="0"] [data-prompt]'
            below = await pg.evaluate(
                """(sel) => {
                  const head = document.querySelector(sel).getBoundingClientRect();
                  const card = document.querySelector('main [data-turn="0"] [data-error-card]').getBoundingClientRect();
                  return { below: head.bottom < card.top, headBottom: head.bottom, cardTop: card.top };
                }""",
                header_sel,
            )
            assert below["below"], (prompt, below)
            await click(pg, 'main [data-turn="0"] [data-error-card] button[aria-expanded]')
            detail = await pg.locator('main [data-turn="0"] [data-error-detail]').inner_text()
            assert detail.splitlines() == ["usage_limit", QUOTA], (prompt, detail)

            await push_live_turn(case_id, prompt, follow_up=True)
            assert await pg.locator("main [data-error-card]").count() == 1, (prompt, "history")
            assert await pg.locator('main [data-turn="0"] [data-error-card]').count() == 1, (prompt, "history")
            assert await pg.locator('main [data-turn="1"] [data-error-card]').count() == 0, (prompt, "history")
            assert await pg.locator("main .conversation-error [data-error-card]").count() == 0, (prompt, "history")
            order = await pg.evaluate(
                """(sel) => {
                  const head = document.querySelector(sel).getBoundingClientRect();
                  const card = document.querySelector('main [data-turn="0"] [data-error-card]').getBoundingClientRect();
                  const next = document.querySelector('main [data-turn="1"] [data-prompt]').getBoundingClientRect();
                  return { inOrder: head.bottom < card.top && card.bottom < next.top, headBottom: head.bottom, cardTop: card.top, cardBottom: card.bottom, nextTop: next.top };
                }""",
                header_sel,
            )
            assert order["inOrder"], (prompt, order)

        assert not pg.errors, pg.errors
    finally:
        await ctx.close()


async def error_placement(browser, base):
    async with sample(browser, base) as p:
        # 1. Failed turn with matching state.error: one inline error card inside turn 0, no tail card.
        await snapshot(
            p,
            f"""
            const ts = '2026-12-05T10:25:00Z';
            const src = {{ decoder: 'claude-code', decoder_version: '1.3.9', channel: 'transcript' }};
            e.interactions = [];
            e.state = {{ ...e.state, activity: 'idle', error: {{ name: 'usage_limit', message: {QUOTA!r} }} }};
            e.turns = [{{ id: 't1', pos: 1, initiator: {{ kind: 'user' }}, status: 'failed', started_at: ts, ended_at: ts, error: {{ name: 'usage_limit', message: {QUOTA!r} }} }}];
            e.items = [
                {{ id: 'u1', turn: 't1', pos: 1, rev: 1, actor: {{ kind: 'user' }}, created_at: ts, final: true, fallback: 'first try', body: {{ type: 'user_message', text: 'first try', origin: 'client' }}, source: src }},
                {{ id: 'e1', turn: 't1', pos: 2, rev: 1, actor: {{ kind: 'system' }}, created_at: ts, final: true, fallback: {QUOTA!r}, body: {{ type: 'error', name: 'usage_limit', message: {QUOTA!r}, retryable: true }}, source: src }},
            ];
            """,
        )
        assert await p.locator("main [data-error-card]").count() == 1
        assert await p.locator('main [data-turn="0"] [data-error-card]').count() == 1
        assert await p.locator("main .conversation-error [data-error-card]").count() == 0
        assert await p.locator('main [data-turn="0"] [data-copy-reply]').count() == 0
        assert "usage_limit" not in await p.evaluate("document.body.innerText")
        assert QUOTA in await p.evaluate("document.body.innerText")
        await click(p, 'main [data-turn="0"] [data-error-card] button[aria-expanded]')
        detail = await p.locator('main [data-turn="0"] [data-error-detail]').inner_text()
        assert detail.splitlines() == ["usage_limit", QUOTA], detail
        assert await p.locator('main [data-turn="0"] [data-error-detail] button').count() == 1

        # 2. Retry starts before state.error clears: card stays in turn 0, above turn 1, still no tail card.
        await snapshot(
            p,
            f"""
            const ts = '2026-12-05T10:25:00Z';
            const ts2 = '2026-12-05T10:26:00Z';
            const src = {{ decoder: 'claude-code', decoder_version: '1.3.9', channel: 'transcript' }};
            e.turns = [
                e.turns[0],
                {{ id: 't2', pos: 2, initiator: {{ kind: 'user' }}, status: 'running', started_at: ts2 }},
            ];
            e.items = [
                ...e.items,
                {{ id: 'u2', turn: 't2', pos: 3, rev: 1, actor: {{ kind: 'user' }}, created_at: ts2, final: true, fallback: 'try again', body: {{ type: 'user_message', text: 'try again', origin: 'client' }}, source: src }},
            ];
            """,
        )
        assert await p.locator("main [data-error-card]").count() == 1
        assert await p.locator('main [data-turn="0"] [data-error-card]').count() == 1
        assert await p.locator('main [data-turn="1"] [data-error-card]').count() == 0
        assert await p.locator("main .conversation-error [data-error-card]").count() == 0
        order = await p.evaluate(
            """(() => {
                const card = document.querySelector('main [data-turn="0"] [data-error-card]').getBoundingClientRect();
                const retry = document.querySelector('main [data-turn="1"] [data-prompt]').getBoundingClientRect();
                return { above: card.bottom < retry.top, cardBottom: card.bottom, retryTop: retry.top };
            })()"""
        )
        assert order["above"], order

        # 3. state.error clears once retry runs: earlier turn keeps its card in history, no tail card.
        await snapshot(p, "delete e.state.error; e.state.activity = 'working';")
        assert await p.locator("main [data-error-card]").count() == 1
        assert await p.locator('main [data-turn="0"] [data-error-card]').count() == 1
        assert await p.locator("main .conversation-error [data-error-card]").count() == 0

        # 4. Unloaded turns on a subscribed snapshot with state.error: fallback tail card appears outside any turn.
        await snapshot(
            p,
            f"""
            e.turns = [];
            e.items = [];
            e.state = {{ ...e.state, activity: 'idle', error: {{ name: 'agent_exited', message: {EXIT_MSG!r} }} }};
            """,
        )
        assert await p.locator("main [data-error-card]").count() == 1
        assert await p.locator("main [data-turn] [data-error-card]").count() == 0
        assert await p.locator("main .conversation-error [data-error-card]").count() == 1
        await click(p, "main .conversation-error [data-error-card] button[aria-expanded]")
        tail_detail = await p.locator("main .conversation-error [data-error-detail]").inner_text()
        assert tail_detail.splitlines() == ["agent_exited", EXIT_MSG], tail_detail

    # 5. Connected-feed hub path: summary-only tail card, then inline errors in normal and slash command turns.
    await connected_feed_errors(browser, base)

    # 6. Background subagent panel also renders inline error items in place (light theme).
    async with sample(browser, base, extra="&theme=light") as p:
        await snapshot(
            p,
            f"""
            const launch = e.items.find((i) => i.body.type === 'tool_call' && i.body.subagent?.id === 'done');
            const ts = '2026-12-05T10:26:20Z';
            e.items = [
                ...e.items,
                {{
                    id: 'sub-err-1',
                    turn: launch.turn,
                    pos: 999,
                    rev: 1,
                    parent: launch.id,
                    actor: {{ kind: 'subagent', id: 'done' }},
                    created_at: ts,
                    final: true,
                    fallback: {SUB_MSG!r},
                    body: {{ type: 'error', name: 'rate_limited', message: {SUB_MSG!r} }},
                    source: launch.source,
                }},
            ];
            """,
        )
        await click(p, '[data-agent-card="done"]')
        await still(p)
        assert await p.locator(PANEL + " [data-error-card]").count() == 1
        await click(p, PANEL + " [data-error-card] button[aria-expanded]")
        sub_detail = await p.locator(PANEL + " [data-error-detail]").inner_text()
        assert sub_detail.splitlines() == ["rate_limited", SUB_MSG], sub_detail


CASES = {
    "D197": (
        "failed turns (including slash command turns) show their error card inside the turn and keep it after retry without a tail duplicate; summary-only state.error falls back to a tail card; subagent panels render inline errors too",
        error_placement,
    ),
}
