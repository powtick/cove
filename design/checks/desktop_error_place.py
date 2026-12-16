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
    saveWorkspaceFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
    previewFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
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


async def summary_only_fallback(browser, base):
    """Real summary-only hub path (no subscription snapshot yet) -> tail card via useSummaryError, then inline on snapshot."""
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
              const {{ live, feed }} = await import('/src/data/live.ts');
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

        # Once the subscribed snapshot arrives with the matching inline error turn, the tail card hides and the turn renders it.
        await pg.evaluate(
            f"""async () => {{
              const {{ feed }} = await import('/src/data/live.ts');
              const ts = '2026-12-05T10:25:00Z';
              const src = {{ decoder: 'claude-code', decoder_version: '1.3.9', channel: 'transcript' }};
              feed.store.setState({{
                phase: 'live',
                snapshot: {{
                  cursor: {{ epoch: 1, seq: 2 }},
                  has_more_before: false,
                  interactions: [],
                  inputs: [],
                  turns: [{{ id: 't1', pos: 1, initiator: {{ kind: 'user' }}, status: 'failed', started_at: ts, ended_at: ts }}],
                  items: [
                    {{ id: 'u1', turn: 't1', pos: 1, rev: 1, actor: {{ kind: 'user' }}, created_at: ts, final: true, fallback: 'check', body: {{ type: 'user_message', text: 'check', origin: 'client' }}, source: src }},
                    {{ id: 'e1', turn: 't1', pos: 2, rev: 1, actor: {{ kind: 'system' }}, created_at: ts, final: true, fallback: {QUOTA!r}, body: {{ type: 'error', name: 'usage_limit', message: {QUOTA!r} }}, source: src }},
                  ],
                  session: {{
                    id: 's-err',
                    agent: {{ id: 'claude-code', name: 'Claude Code', support: 'supported' }},
                    source: 'terminal',
                    title: 'Summary only error',
                    title_source: 'auto',
                    origin: {{ kind: 'new' }},
                    state: {{ presence: 'live', activity: 'idle', since: ts, fresh: true, error: {{ name: 'usage_limit', message: {QUOTA!r} }} }},
                    capabilities: {{ 'session.prompt@1': {{}} }},
                    created_at: ts,
                    updated_at: ts,
                    last_activity_at: ts,
                  }},
                }},
              }});
            }}"""
        )
        await still(pg)
        assert await pg.locator("main [data-error-card]").count() == 1
        assert await pg.locator('main [data-turn="0"] [data-error-card]').count() == 1
        assert await pg.locator("main .conversation-error [data-error-card]").count() == 0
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
        assert QUOTA not in await p.evaluate("document.body.innerText")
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

    # 5. Summary-only (no subscription snapshot yet) shows the tail card via useSummaryError, then hands off to inline.
    await summary_only_fallback(browser, base)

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
        "failed turns show their error card inside the turn and keep it after retry without a tail duplicate; summary-only state.error falls back to a tail card; subagent panels render inline errors too",
        error_placement,
    ),
}
