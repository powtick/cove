"""Desktop regression D199: closing a session waits for list confirmation without premature navigation."""

from desktop_error_place import LIVE_INIT
from harness import still

CLOSE_INIT = (
    LIVE_INIT
    + """
(() => {
  const handlers = new Set();
  window.cove.onCommand = (h) => { handlers.add(h); return () => handlers.delete(h); };
  window.__fireMenuCommand = (cmd) => { for (const h of handlers) h(cmd); };
})();
"""
)

SEED_SCRIPT = """async () => {
  const { live } = await import('/src/data/live.ts');
  const { useStore } = await import('/src/store.ts');
  const { useOpsState } = await import('/src/data/ops-state.ts');
  const { CoveError } = await import('/src/data/link.ts');
  if (!live.store.getState().domains['h-err']) await live.refresh();
  const ts = '2026-12-17T10:00:00Z';
  const makeSession = (id, title, openedAt) => ({
    device: 'd-1',
    created_by: { kind: 'device', device: 'd-1', client: 'c1' },
    opened_at: openedAt,
    worktree: { id: 'wt-1', path: '/tmp/cove', branch: 'main' },
    summary: {
      id,
      title,
      agent: { id: 'codex', name: 'Codex', support: 'supported' },
      workspace: { id: 'ws-1', name: 'cove', branch: 'main' },
      created_at: openedAt,
      updated_at: openedAt,
      last_activity_at: openedAt,
      state: { presence: 'live', activity: 'idle', since: openedAt, fresh: true },
    },
  });
  const domain = live.store.getState().domains['h-err'];
  const sessions = {
    's-a': makeSession('s-a', '接手 Cove 会话', '2026-12-17T10:00:00Z'),
    's-b': makeSession('s-b', 'Keep Open', '2026-12-17T10:01:00Z'),
    's-rev': makeSession('s-rev', 'Opposite Order', '2026-12-17T10:02:00Z'),
    's-rev-ok': makeSession('s-rev-ok', 'Opposite Order Success', '2026-12-17T10:02:30Z'),
    's-err': makeSession('s-err', 'Refused Close', '2026-12-17T10:03:00Z'),
    's-unk': makeSession('s-unk', 'Unknown Close', '2026-12-17T10:04:00Z'),
    's-unk-check': makeSession('s-unk-check', 'Unknown Checked During Reset', '2026-12-17T10:04:30Z'),
    's-other': makeSession('s-other', 'Other Session', '2026-12-17T10:05:00Z'),
    's-sw1': makeSession('s-sw1', 'Switch Away', '2026-12-17T10:06:00Z'),
    's-sw2': makeSession('s-sw2', 'Open New While Waiting', '2026-12-17T10:07:00Z'),
  };
  live.store.setState({
    domains: {
      ...live.store.getState().domains,
      'h-err': {
        ...domain,
        ready: true,
        loaded: true,
        synced: { ...domain.synced, sessions: 'live', devices: 'live', worktrees: 'live' },
        data: {
          ...domain.data,
          cursors: { sessions: { epoch: 'e1', seq: 1 }, devices: { epoch: 'e1', seq: 1 } },
          devices: {
            'd-1': {
              id: 'd-1', name: 'Mac mini', platform: 'macos', is_hub: true, online: true, local: true, version: 1, clients: [],
              node: { host_id: 'host-1', version: '0.2.0', online: true, last_seen_at: ts, agents: [] },
            },
          },
          workspaces: {
            'ws-1': {
              id: 'ws-1', device: 'd-1', kind: 'git', name: 'cove', path: '/tmp/cove', position: 0,
              repo: { name: 'cove', identity: 'git:cove' },
              worktrees: [{ id: 'wt-1', name: 'cove', path: '/tmp/cove', branch: 'main', main: true, live_sessions: Object.keys(sessions).length }],
            },
          },
          sessions,
        },
      },
    },
  });
  const link = live.link('h-err');
  const origCmd = link.command.bind(link);
  const origReq = link.request.bind(link);
  Object.defineProperty(link, 'ready', { get: () => true });
  const pending = {};
  const calls = [];
  let pendingCheck = null;
  link.request = async (method, params) => {
    if (method === '_cove/request/get') {
      return new Promise((resolve) => {
        pendingCheck = (result = { state: 'done', op: 'session/close', result: {} }) => resolve(result);
      });
    }
    return origReq(method, params);
  };
  link.command = async (request, ...args) => {
    if (request.method !== 'session/close') return origCmd(request, ...args);
    const sid = request.params.session;
    calls.push(sid);
    return new Promise((resolve, reject) => {
      pending[sid] = { resolve: () => resolve({}), reject };
    });
  };
  const archive = (sid) => {
    const hd = live.store.getState().domains['h-err'];
    const s = hd.data.sessions[sid];
    if (!s) return;
    const next = { ...s, archived_at: ts, summary: { ...s.summary, archived_at: ts } };
    live.store.setState({
      domains: {
        ...live.store.getState().domains,
        'h-err': { ...hd, data: { ...hd.data, sessions: { ...hd.data.sessions, [sid]: next } } },
      },
    });
  };
  const restoreArchived = (sid, title) => {
    const hd = live.store.getState().domains['h-err'];
    const base = makeSession(sid, title, ts);
    const archived = { ...base, archived_at: ts, summary: { ...base.summary, archived_at: ts } };
    live.store.setState({
      domains: {
        ...live.store.getState().domains,
        'h-err': {
          ...hd,
          synced: { ...hd.synced, sessions: 'live' },
          data: { ...hd.data, sessions: { ...hd.data.sessions, [sid]: archived } },
        },
      },
    });
  };
  const setSync = (phase, clearSessions = false) => {
    const hd = live.store.getState().domains['h-err'];
    live.store.setState({
      domains: {
        ...live.store.getState().domains,
        'h-err': {
          ...hd,
          synced: { ...hd.synced, sessions: phase },
          data: clearSessions ? { ...hd.data, sessions: {} } : hd.data,
        },
      },
    });
  };
  const glitches = [];
  useStore.subscribe((s) => {
    if (s.snap.sessions.some((x) => x.id === 'h-err/s-a') && s.detail.kind === 'empty') {
      glitches.push({ detail: s.detail, active: s.snap.sessions.map((x) => x.id) });
    }
  });
  window.__closeTest = { useStore, useOpsState, CoveError, live, pending, calls, archive, restoreArchived, setSync, finishCheck: (res) => pendingCheck?.(res), glitches };
  useStore.getState().openSession('h-err/s-a');
}"""

VIEW_EXPR = """() => {
  const { useStore, useOpsState, calls, glitches } = window.__closeTest;
  const s = useStore.getState();
  const ops = useOpsState.getState();
  return {
    active: s.snap.sessions.map((x) => x.id),
    archived: s.snap.archived.map((x) => x.id),
    detail: s.detail,
    cursor: s.cursor,
    closing: Object.keys(s.closing),
    calls: [...calls],
    closeLogs: s.log.filter((x) => x.action === 'close').map((x) => x.session),
    errors: ops.errors,
    unknowns: Object.keys(ops.unknowns),
    glitches: [...glitches],
  };
}"""


async def close_wait(browser, base):
    """Real connected-renderer checks for delayed close confirmation, opposite order, failures, reconnects, and navigation races."""
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(CLOSE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        await pg.evaluate(SEED_SCRIPT)
        await still(pg)

        press_cmd_w = "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, bubbles: true, cancelable: true }))"

        # 1. Delayed archive after RPC accept + shortcut/menu alignment + duplicate close suppression.
        await pg.evaluate(press_cmd_w)
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["calls"] == ["s-a"] and v["closeLogs"] == ["h-err/s-a"], v
        assert v["detail"] == {"kind": "session", "id": "h-err/s-a", "face": "chat"} and v["cursor"] == "s:h-err/s-a", v
        assert "h-err/s-a" in v["active"] and v["closing"] == ["h-err/s-a"], v

        # Title bar menu and sidebar context menu "关闭会话" items must be disabled while closing; repeat shortcut & app menu send nothing.
        await pg.locator("main header [aria-label='更多']").click()
        await still(pg)
        close_item = pg.get_by_role("menuitem", name="关闭会话")
        assert await close_item.get_attribute("aria-disabled") == "true" or await close_item.get_attribute("data-disabled") is not None
        await pg.keyboard.press("Escape")
        await still(pg)
        await pg.click("[data-row-key='s:h-err/s-a']", button="right")
        await still(pg)
        row_close = pg.get_by_role("menuitem", name="关闭会话")
        assert await row_close.get_attribute("aria-disabled") == "true" or await row_close.get_attribute("data-disabled") is not None
        await pg.keyboard.press("Escape")
        await still(pg)
        await pg.evaluate(press_cmd_w)
        await pg.evaluate("window.__fireMenuCommand('closeSession')")
        await still(pg)

        # RPC resolves before list archives s-a: detail and selection must still stay on s-a, and repeat shortcut/menu still ignored.
        await pg.evaluate("window.__closeTest.pending['s-a'].resolve()")
        await still(pg)
        await pg.evaluate(press_cmd_w)
        await pg.evaluate("window.__fireMenuCommand('closeSession')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["calls"] == ["s-a"] and v["closeLogs"] == ["h-err/s-a"], v
        assert v["detail"] == {"kind": "session", "id": "h-err/s-a", "face": "chat"} and v["cursor"] == "s:h-err/s-a", v
        assert "h-err/s-a" in v["active"] and v["closing"] == ["h-err/s-a"], v

        # List confirms archive: row leaves active list and detail moves to empty atomically with zero intermediate frame.
        await pg.evaluate("window.__closeTest.archive('s-a')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert "h-err/s-a" not in v["active"] and "h-err/s-a" in v["archived"], v
        assert v["detail"] == {"kind": "empty"} and v["cursor"] is None and v["closing"] == [], v
        assert v["glitches"] == [], v["glitches"]

        # 2. Historical archive still opens and stays open; ⌘W / menu do nothing on archived sessions or outside Sessions module.
        await pg.evaluate("window.__closeTest.useStore.getState().openSession('h-err/s-a')")
        await still(pg)
        await pg.evaluate(press_cmd_w)
        await pg.evaluate("window.__fireMenuCommand('closeSession')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-a" and v["calls"] == ["s-a"], v
        assert await pg.get_by_role("button", name="恢复会话").is_visible()

        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-b'); st.setModule('settings'); })()")
        await still(pg)
        await pg.evaluate(press_cmd_w)
        await pg.evaluate("window.__fireMenuCommand('closeSession')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["calls"] == ["s-a"], v
        await pg.evaluate("window.__closeTest.useStore.getState().setModule('sessions')")
        await still(pg)

        # 3. Opposite order: list archive arrives before session/close RPC settles (both late failure and late success stay clean).
        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-rev'); st.close('h-err/s-rev'); })()")
        await still(pg)
        await pg.evaluate("window.__closeTest.archive('s-rev')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"] == {"kind": "empty"} and v["closing"] == [] and "h-err/s-rev" in v["archived"], v
        await pg.evaluate("window.__closeTest.pending['s-rev'].reject(new Error('late_error'))")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert "h-err/s-rev" not in v["errors"] and "h-err/s-rev" not in v["unknowns"], v

        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-rev-ok'); st.close('h-err/s-rev-ok'); })()")
        await still(pg)
        await pg.evaluate("window.__closeTest.archive('s-rev-ok')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"] == {"kind": "empty"} and v["closing"] == [] and "h-err/s-rev-ok" in v["archived"], v
        await pg.evaluate("window.__closeTest.pending['s-rev-ok'].resolve()")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"] == {"kind": "empty"} and v["closing"] == [] and "h-err/s-rev-ok" not in v["errors"], v

        # 4. Refused close keeps detail open with inline alert and allows retry via native menu command.
        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-err'); st.close('h-err/s-err'); })()")
        await still(pg)
        await pg.evaluate("window.__closeTest.pending['s-err'].reject(new Error('refused'))")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-err" and v["closing"] == [] and v["errors"].get("h-err/s-err") == "refused", v
        assert await pg.locator("[data-ops-error='h-err/s-err']").is_visible()
        await pg.evaluate("window.__fireMenuCommand('closeSession')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["calls"].count("s-err") == 2 and v["closing"] == ["h-err/s-err"], v
        await pg.evaluate("(() => { window.__closeTest.pending['s-err'].resolve(); window.__closeTest.archive('s-err'); })()")
        await still(pg)

        # 5. Result unknown + disconnect/reset relist keeps detail until reconnect confirms archive, then clears unknown notice.
        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-unk'); st.close('h-err/s-unk'); })()")
        await still(pg)
        await pg.evaluate("window.__closeTest.pending['s-unk'].reject(new window.__closeTest.CoveError('connection_lost'))")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-unk" and "h-err/s-unk" in v["unknowns"] and v["closing"] == [], v
        assert await pg.locator("[data-ops-unknown='h-err/s-unk']").is_visible()
        # Reset empties sessions while listing: must NOT jump away yet.
        await pg.evaluate("window.__closeTest.setSync('listing', true)")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-unk", v
        # Reconnect reaches authoritative live state without s-unk: now navigates away and clears unknown.
        await pg.evaluate("window.__closeTest.setSync('live', false)")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"] == {"kind": "empty"} and "h-err/s-unk" not in v["unknowns"], v

        # 5b. M1: clicking "Check result" returning `done` while sessions are empty in reset/listing keeps closing armed until live archive arrives.
        await pg.evaluate(
            """() => {
              const { live, useStore } = window.__closeTest;
              const ts = '2026-12-17T10:04:30Z';
              const hd = live.store.getState().domains['h-err'];
              const s = {
                device: 'd-1', created_by: { kind: 'device', device: 'd-1', client: 'c1' }, opened_at: ts,
                worktree: { id: 'wt-1', path: '/tmp/cove', branch: 'main' },
                summary: { id: 's-unk-check', title: 'Unknown Checked During Reset', agent: { id: 'codex', name: 'Codex', support: 'supported' }, workspace: { id: 'ws-1', name: 'cove', branch: 'main' }, created_at: ts, updated_at: ts, last_activity_at: ts, state: { presence: 'live', activity: 'idle', since: ts, fresh: true } },
              };
              live.store.setState({ domains: { ...live.store.getState().domains, 'h-err': { ...hd, synced: { ...hd.synced, sessions: 'live' }, data: { ...hd.data, sessions: { ...hd.data.sessions, 's-unk-check': s } } } } });
              useStore.getState().openSession('h-err/s-unk-check');
              useStore.getState().close('h-err/s-unk-check');
            }"""
        )
        await still(pg)
        await pg.evaluate("window.__closeTest.pending['s-unk-check'].reject(new window.__closeTest.CoveError('connection_lost'))")
        await still(pg)
        check_btn = pg.locator("[data-ops-unknown='h-err/s-unk-check'] button").first
        await check_btn.click()
        await still(pg)
        # While `_cove/request/get` is in flight, sessions reset to listing/empty before the check resolves `done`.
        await pg.evaluate("window.__closeTest.setSync('listing', true)")
        await still(pg)
        await pg.evaluate("window.__closeTest.finishCheck()")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-unk-check" and "h-err/s-unk-check" not in v["unknowns"] and v["closing"] == ["h-err/s-unk-check"], v
        # Reconnect finishes with s-unk-check archived: must leave atomically instead of staying on the archived page.
        await pg.evaluate("window.__closeTest.restoreArchived('s-unk-check', 'Unknown Checked During Reset')")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"] == {"kind": "empty"} and v["cursor"] is None and v["closing"] == [] and "h-err/s-unk-check" in v["archived"], v

        # 6. Closing another session, switching sessions while waiting, and opening New Session while waiting.
        await pg.evaluate(
            """() => {
              const { live, useStore } = window.__closeTest;
              const ts = '2026-12-17T10:00:00Z';
              const make = (id, title, at) => ({
                device: 'd-1', created_by: { kind: 'device', device: 'd-1', client: 'c1' }, opened_at: at,
                worktree: { id: 'wt-1', path: '/tmp/cove', branch: 'main' },
                summary: { id, title, agent: { id: 'codex', name: 'Codex', support: 'supported' }, workspace: { id: 'ws-1', name: 'cove', branch: 'main' }, created_at: at, updated_at: at, last_activity_at: at, state: { presence: 'live', activity: 'idle', since: at, fresh: true } },
              });
              const hd = live.store.getState().domains['h-err'];
              live.store.setState({ domains: { ...live.store.getState().domains, 'h-err': { ...hd, data: { ...hd.data, sessions: { 's-b': make('s-b', 'Keep Open', ts), 's-other': make('s-other', 'Other Session', ts), 's-sw1': make('s-sw1', 'Switch Away', ts), 's-sw2': make('s-sw2', 'Open New', ts) } } } } });
              useStore.getState().openSession('h-err/s-b');
            }"""
        )
        await still(pg)
        # Close another row via its sidebar context menu while viewing s-b.
        await pg.click("[data-row-key='s:h-err/s-other']", button="right")
        await still(pg)
        await pg.get_by_role("menuitem", name="关闭会话").click()
        await still(pg)
        await pg.evaluate("(() => { window.__closeTest.pending['s-other'].resolve(); window.__closeTest.archive('s-other'); })()")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-b" and "h-err/s-other" in v["archived"], v

        # Switch to s-b while s-sw1 close is waiting: s-b stays open.
        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-sw1'); st.close('h-err/s-sw1'); st.openSession('h-err/s-b'); })()")
        await still(pg)
        await pg.evaluate("(() => { window.__closeTest.pending['s-sw1'].resolve(); window.__closeTest.archive('s-sw1'); })()")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["id"] == "h-err/s-b" and v["cursor"] == "s:h-err/s-b" and v["closing"] == [], v

        # Open New Session and type a draft while s-sw2 close is waiting: draft and new page stay intact.
        await pg.evaluate("(() => { const st = window.__closeTest.useStore.getState(); st.openSession('h-err/s-sw2'); st.close('h-err/s-sw2'); st.newSession(null); })()")
        await still(pg)
        await pg.locator("main textarea").fill("keep new session draft")
        await pg.evaluate("(() => { window.__closeTest.pending['s-sw2'].resolve(); window.__closeTest.archive('s-sw2'); })()")
        await still(pg)
        v = await pg.evaluate(VIEW_EXPR)
        assert v["detail"]["kind"] == "new" and v["closing"] == [], v
        assert await pg.locator("main textarea").input_value() == "keep new session draft"

        assert not pg.errors, pg.errors
    finally:
        await ctx.close()


CASES = {
    "D199": (
        "closing a session keeps detail and selection until the session list confirms archiving or removal across delayed sync, opposite order, failures, reconnects, and navigation",
        close_wait,
    ),
}
