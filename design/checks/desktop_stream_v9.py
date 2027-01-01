"""Conversation Stream V9 desktop regressions: docked step checklist, non-blocking async replies/questions, and turn failures."""

from desktop_background import click
from desktop_error_place import LIVE_INIT
from harness import still


async def stream_v9(browser, base):
    """Real connected-feed checks for docked Session.todos steps, non-blocking delivery=async, and turn failure outside fold."""
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(LIVE_INIT)
    try:
        await pg.goto(base, wait_until="networkidle")
        await still(pg)

        # Seed a live session with active Session.todos, a plain async update, and a multi-question async message.
        await pg.evaluate(
            """async () => {
              const { live, feeds } = await import('/src/data/live.ts');
              const { useStore } = await import('/src/store.ts');
              if (!live.store.getState().domains['h-err']) await live.refresh();
              const ts = '2026-12-17T10:00:00Z';
              const src = { decoder: 'codex', decoder_version: '0.177.4', channel: 'transcript' };
              const state = { presence: 'live', activity: 'working', since: ts, fresh: true };
              const domain = live.store.getState().domains['h-err'];
              const baseSession = {
                id: 's-v9',
                title: 'Stream V9 check',
                agent: { id: 'codex', name: 'Codex' },
                host: { id: 'd-1', name: 'Mac mini' },
                workspace: { id: 'ws-1', name: 'cove', path: '/tmp/cove', branch: 'main' },
                created_at: ts,
                last_activity_at: ts,
                state,
                capabilities: { 'session.prompt@1': {}, 'session.queue@1': {}, 'session.steering@1': {} },
                todos: {
                  item: 'todo-call-1',
                  turn: 't-live',
                  updated_at: ts,
                  entries: [
                    { text: 'Inspect protocol', status: 'completed' },
                    { text: 'Wire step checklist', status: 'in_progress' },
                    { text: 'Verify async UI', status: 'pending' },
                  ],
                },
              };
              live.store.setState({
                domains: {
                  ...live.store.getState().domains,
                  'h-err': {
                    ...domain,
                    ready: true,
                    loaded: true,
                    data: {
                      ...domain.data,
                      cursors: { sessions: 'c1', devices: 'c1' },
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
                          worktrees: [{ id: 'wt-1', name: 'cove', path: '/tmp/cove', branch: 'main', main: true, live_sessions: 1 }],
                        },
                      },
                      sessions: {
                        's-v9': {
                          device: 'd-1',
                          created_by: { kind: 'device', device: 'd-1', client: 'c1' },
                          opened_at: ts,
                          worktree: { id: 'wt-1', path: '/tmp/cove', branch: 'main' },
                          summary: {
                            id: 's-v9',
                            title: 'Stream V9 check',
                            agent: { id: 'codex', name: 'Codex', support: 'supported' },
                            workspace: { id: 'ws-1', name: 'cove', branch: 'main' },
                            created_at: ts,
                            updated_at: ts,
                            last_activity_at: ts,
                            state,
                            pending_interactions: 0,
                          },
                        },
                      },
                    },
                  },
                },
              });
              useStore.getState().openSession('h-err/s-v9');
              const feed = feeds.of('h-err/s-v9');
              feed.store.setState({
                open: { hubId: 'h-err', id: 's-v9' },
                phase: 'live',
                error: undefined,
                snapshot: {
                  session: baseSession,
                  cursor: { epoch: 1, seq: 10 },
                  has_more_before: false,
                  interactions: [],
                  inputs: [],
                  turns: [
                    { id: 't-failed', pos: 1, initiator: { kind: 'user' }, status: 'failed', started_at: ts, ended_at: '2026-12-17T10:00:08Z', error: { name: 'provider_error', message: 'Upstream returned 503' } },
                    { id: 't-live', pos: 2, initiator: { kind: 'user' }, status: 'running', started_at: '2026-12-17T10:01:00Z' },
                  ],
                  items: [
                    { id: 'u-0', turn: 't-failed', pos: 1, rev: 1, actor: { kind: 'user' }, created_at: ts, final: true, fallback: 'run checks', body: { type: 'user_message', text: 'run checks', origin: 'client' }, source: src },
                    { id: 'tc-0', turn: 't-failed', pos: 2, rev: 1, actor: { kind: 'tool' }, created_at: ts, final: true, fallback: 'Read a.ts', body: { type: 'tool_call', call_id: 'c0', name: 'Read', title: 'Read a.ts', kind: 'read', status: 'completed', input: { file_path: 'a.ts' } }, source: src },
                    { id: 'u-1', turn: 't-live', pos: 3, rev: 1, actor: { kind: 'user' }, created_at: '2026-12-17T10:01:00Z', final: true, fallback: 'continue', body: { type: 'user_message', text: 'continue', origin: 'client' }, source: src },
                    {
                      id: 'async-plain',
                      turn: 't-live',
                      pos: 4,
                      rev: 1,
                      actor: { kind: 'agent' },
                      created_at: '2026-12-17T10:01:05Z',
                      final: true,
                      fallback: 'Heads up: build is green.',
                      body: { type: 'agent_message', text: 'Heads up: build is green.', phase: 'final', delivery: 'async' },
                      source: src,
                    },
                    {
                      id: 'async-ask',
                      turn: 't-live',
                      pos: 5,
                      rev: 1,
                      actor: { kind: 'agent' },
                      created_at: '2026-12-17T10:01:10Z',
                      final: true,
                      fallback: 'Two quick preferences while I continue.',
                      body: {
                        type: 'agent_message',
                        text: 'Two quick preferences while I continue.',
                        phase: 'final',
                        delivery: 'async',
                        questions: [
                          { title: 'Keep existing API?', options: ['Yes', 'Rename'] },
                          { title: 'Include migration?' },
                        ],
                      },
                      source: src,
                    },
                  ],
                },
              });
            }"""
        )
        await still(pg)

        # 1. Terminal failed turn without inline error item shows ErrorCard outside "Worked for", with reason and no raw error code outside Details.
        turn0_card = pg.locator('main [data-turn="0"] [data-error-card]')
        assert await turn0_card.count() == 1
        card_text = await turn0_card.inner_text()
        assert "Upstream returned 503" in card_text and "provider_error" not in card_text, card_text

        # 2. Type into the main composer — must stay editable and draft preserved across Step Checklist and Async interactions.
        composer = pg.locator(".composer-block textarea")
        await composer.fill("main composer draft")
        await still(pg)

        # 3. Docked Step Checklist is expanded by default, toggles to compact bar and back without losing draft.
        checklist = pg.locator("[data-step-checklist]")
        toggle = pg.locator("[data-step-checklist-toggle]")
        assert await checklist.count() == 1
        assert await toggle.get_attribute("aria-expanded") == "true"
        assert await checklist.get_attribute("data-compact") is None
        await click(pg, "[data-step-checklist-toggle]")
        await still(pg)
        assert await toggle.get_attribute("aria-expanded") == "false"
        assert await checklist.get_attribute("data-compact") == ""
        assert await composer.input_value() == "main composer draft"
        await click(pg, "[data-step-checklist-toggle]")
        await still(pg)
        assert await toggle.get_attribute("aria-expanded") == "true"
        assert await checklist.get_attribute("data-compact") is None

        # 4. Non-blocking async question card: selecting option does NOT auto-send, Later folds preserving selection, Skip dismisses cleanly.
        async_card = pg.locator("[data-async-question]")
        assert await async_card.count() == 1
        await click(pg, '[data-async-choice="0"]')
        await still(pg)
        assert await pg.locator('[data-async-choice="0"]').get_attribute("aria-pressed") == "true"
        # Fold with Later button, then expand again: selection must survive.
        await pg.locator('[data-async-question] button[aria-label="稍后"]').click()
        await still(pg)
        assert await pg.locator("[data-async-question-folded]").count() == 1
        await click(pg, "[data-async-question-folded]")
        await still(pg)
        assert await pg.locator('[data-async-choice="0"]').get_attribute("aria-pressed") == "true"
        # Skip dismisses the question card while keeping the turn live and composer draft intact; inline Answer reopens it.
        await pg.locator('[data-async-question] button[aria-label="跳过"]').click()
        await still(pg)
        assert await pg.locator("[data-async-question]").count() == 0
        assert await pg.locator('[data-async-reopen="async-ask"]').count() == 1
        assert await composer.input_value() == "main composer draft"

        # 5. Plain async message Reply button opens non-blocking reply card without touching main composer draft.
        await click(pg, '[data-async-reply="async-plain"]')
        await still(pg)
        assert await pg.locator("[data-async-reply-card]").count() == 1
        await pg.locator("[data-async-reply-card] textarea").fill("sounds good")
        assert await composer.input_value() == "main composer draft"

        # 6. Blocking interaction card takes priority over async dock; async reply draft survives underneath.
        await pg.evaluate(
            """async () => {
              const feed = (await import('/src/data/live.ts')).feeds.of('h-err/s-v9');
              const snap = feed.store.getState().snapshot;
              feed.store.setState({
                snapshot: {
                  ...snap,
                  interactions: [{
                    id: 'int-block',
                    turn: 't-live',
                    kind: 'permission',
                    state: 'pending',
                    occurrence: 'occ-1',
                    title: 'Run git status',
                    prompt: 'Run git status?',
                    answerable: ['client'],
                    options: [{ id: 'allow', kind: 'allow_once', label: 'Allow once' }, { id: 'deny', kind: 'deny', label: 'Deny' }],
                    created_at: '2026-12-17T10:01:20Z',
                  }],
                },
              });
            }"""
        )
        await still(pg)
        assert await pg.locator("[data-async-reply-card]").count() == 0

        # Clear blocking card -> async reply card returns with preserved draft; clear todos -> step checklist disappears.
        await pg.evaluate(
            """async () => {
              const feed = (await import('/src/data/live.ts')).feeds.of('h-err/s-v9');
              const snap = feed.store.getState().snapshot;
              feed.store.setState({
                snapshot: {
                  ...snap,
                  interactions: [],
                  session: { ...snap.session, todos: { item: 'todo-call-2', turn: 't-live', updated_at: '2026-12-17T10:01:30Z', entries: [] } },
                },
              });
            }"""
        )
        await still(pg)
        assert await pg.locator("[data-step-checklist]").count() == 0
        assert await pg.locator("[data-async-reply-card] textarea").input_value() == "sounds good"
        assert await composer.input_value() == "main composer draft"

        # 7. Async M1/M2 UI: unknown receipt shows "送达未确认" preserving draft; late `input_closed` failure updates footer and restores Reply with preserved draft.
        await pg.evaluate(
            """async () => {
              const feed = (await import('/src/data/live.ts')).feeds.of('h-err/s-v9');
              const { useAsyncState, asyncReplyExt } = await import('/src/data/async-replies.ts');
              const snap = feed.store.getState().snapshot;
              // Reopen async-ask and reflect an unknown pending input from snapshot -> footer says 送达未确认, question card hides, draft preserved.
              useAsyncState.getState().reopenQuestion('h-err/s-v9', 'async-ask');
              feed.store.setState({
                snapshot: {
                  ...snap,
                  inputs: [{
                    id: 'async-reply:async-ask',
                    rev: 1,
                    kind: 'prompt',
                    parts: [{ type: 'text', text: 'Yes' }],
                    state: 'unknown',
                    created_at: '2026-12-17T10:01:31Z',
                    updated_at: '2026-12-17T10:01:31Z',
                    ext: asyncReplyExt('async-ask'),
                  }],
                },
              });
            }"""
        )
        await still(pg)
        assert await pg.locator("[data-async-question]").count() == 0
        assert await pg.locator('[data-async-message="async-ask"] [data-async-status="unconfirmed"]').inner_text() == "送达未确认"

        # Simulate late non-retryable steer failure on async-plain via feed.onEngine('input_closed'): footer shows 回答未能发出 and Reply button remains usable with draft intact.
        await pg.evaluate(
            """async () => {
              const feed = (await import('/src/data/live.ts')).feeds.of('h-err/s-v9');
              const { useAsyncState, asyncReplyExt } = await import('/src/data/async-replies.ts');
              useAsyncState.getState().receiveReceipt('h-err/s-v9', 'async-plain', {
                input_id: 'async-reply:async-plain',
                state: 'sending',
                replayed: false,
                ext: asyncReplyExt('async-plain'),
              });
              feed.onEngine('h-err', {
                type: 'input_closed',
                session: 's-v9',
                input: {
                  id: 'async-reply:async-plain',
                  rev: 2,
                  kind: 'steer',
                  parts: [{ type: 'text', text: 'sounds good' }],
                  state: 'failed',
                  retryable: false,
                  created_at: '2026-12-17T10:01:32Z',
                  updated_at: '2026-12-17T10:01:32Z',
                  ext: asyncReplyExt('async-plain'),
                },
              });
            }"""
        )
        await still(pg)
        assert await pg.locator('[data-async-message="async-plain"] [data-async-status="failed"]').inner_text() == "回答未能发出"
        await click(pg, '[data-async-reply="async-plain"]')
        await still(pg)
        assert await pg.locator("[data-async-reply-card] textarea").input_value() == "sounds good"
        assert await pg.evaluate("import('/src/data/async-replies.ts').then(m => m.useAsyncState.getState().nextInputId('h-err/s-v9', 'async-plain'))") == "async-retry:1:async-plain"
        await inbox_questions(pg)
        assert pg.errors == [], pg.errors
    finally:
        await ctx.close()


async def inbox_questions(pg):
    """The same question in the conversation and a versioned inbox, including a second client's changes."""
    await pg.evaluate("""async () => {
        const { live } = await import('/src/data/live.ts');
        const { useAsyncState } = await import('/src/data/async-replies.ts');
        const feed = (await import('/src/data/live.ts')).feeds.of('h-err/s-v9');
        feed.store.setState({snapshot:{...feed.store.getState().snapshot,inputs:[]}});
        const { CoveError } = await import('/src/data/link.ts');
        useAsyncState.getState().resetForTests();
        const at = '2026-12-17T10:01:10Z';
        const row = { id:'entry', kind:'pending', session:'s-v9', request:'async-ask', occurrence:at, at,
          interaction_kind:'question', waits:false, seen:true, title:'Stream V9 check', version:1 };
        window.questionInbox = (state, version, phase='live') => {
          live.store.setState(s => {
            const d = s.domains['h-err'];
            return {domains:{...s.domains, 'h-err':{...d,
              hello:{...d.hello, modules:['inbox'], constants:{}, client:{device:'d-1',id:'c1'}},
              synced:{...d.synced,inbox:phase},
              data:{...d.data,inbox:state ? {entry:{...row,state,version}} : {}}
            }}};
          });
        };
        window.questionWrites = [];
        const link = live.link('h-err');
        Object.defineProperty(link, 'ready', {value:true, configurable:true});
        const request = link.request.bind(link);
        link.request = async (op, p) => {
          if (!op.startsWith('_cove/inbox/')) return request(op,p);
          window.questionWrites.push([op,p]);
          return new Promise((resolve,reject) => {
            window.finishMark = state => {
              if (!state) return reject(new CoveError('forbidden'));
              window.questionInbox(state === 'done' ? null : state,p.version+1);
              resolve({entry:{...row,state,version:p.version+1}});
            };
          });
        };
        window.questionInbox('open',1,'listing');
    }""")
    card = pg.locator('[data-async-question]')
    reopen = pg.locator('[data-async-reopen="async-ask"]')
    await still(pg)
    assert await card.count() == 0
    await pg.evaluate("questionInbox(null,1)")
    await still(pg)
    assert await card.count() == 0 and await reopen.count() == 1
    await pg.evaluate("questionInbox('open',1)")
    await card.wait_for()
    await card.locator("textarea").fill("keep this")
    await card.locator("textarea").press("Escape")
    await click(pg, "[data-async-question-folded]")
    assert await pg.evaluate("questionWrites") == []
    await card.get_by_role("button", name="跳过").click()
    assert await card.count() == 0
    await pg.evaluate("finishMark(null)")
    await card.wait_for()
    assert await pg.locator('[data-ops-error="h-err/s-v9"]').count() == 1
    await card.get_by_role("button", name="跳过").click()
    await pg.evaluate("finishMark('done')")
    await still(pg)
    assert await card.count() == 0
    # A fresh page has no local dismissals or pending moves to remember the close.
    await pg.evaluate("""async () => {
        const { useInbox } = await import('/src/inbox/store.ts');
        useInbox.setState({moves:{}});
        const { useAsyncState } = await import('/src/data/async-replies.ts');
        useAsyncState.setState({dismissed:{}});
    }""")
    await still(pg)
    assert await card.count() == 0
    await reopen.click()
    assert await card.locator("textarea").input_value() == "keep this"
    await pg.evaluate("questionInbox('open',3)")
    await card.locator('button[aria-label="稍后"]').click()
    assert await card.count() == 0
    await pg.evaluate("finishMark('later')")
    await still(pg)
    assert await card.count() == 0
    await pg.evaluate("""async () => {
      const { useInbox } = await import('/src/inbox/store.ts');
      const { openEntry } = await import('/src/inbox/open.ts');
      openEntry(useInbox.getState().entries.find(e => e.request === 'async-ask'));
    }""")
    await card.first.wait_for()
    assert await card.first.locator("textarea").input_value() == "keep this"
    await pg.evaluate("questionInbox('open',5)")
    await still(pg)
    assert await card.count() > 0
    await pg.evaluate("questionInbox(null,6)")
    await still(pg)
    assert await card.count() == 0
    assert await pg.evaluate("questionWrites") == [
        ["_cove/inbox/done", {"entry":"entry","version":1}],
        ["_cove/inbox/done", {"entry":"entry","version":1}],
        ["_cove/inbox/later", {"entry":"entry","version":3}],
    ]

    # Answer from the original message after its entry is gone. Advance just the write's clock.
    await reopen.click()
    await card.wait_for()
    await pg.evaluate("""async () => {
        const {live, clock} = await import('/src/data/live.ts');
        const {CoveError} = await import('/src/data/link.ts');
        window.attempts = [];
        live.link('h-err').command = async (...args) => {
            window.attempts.push(args);
            throw new CoveError('store_failed', {}, true);
        };
        let time = Date.now();
        clock.now = () => time;
        clock.after = (ms, fn) => {
            window.advanceRetry = elapsed => { time += elapsed; fn() };
            return () => {};
        };
    }""")
    await card.get_by_role("button", name="回答", exact=True).click()
    await still(pg)
    assert await card.get_by_role("button", name="正在发送回答").is_disabled()
    await pg.evaluate("advanceRetry(1000)")
    await still(pg)
    calls = await pg.evaluate("attempts")
    assert len(calls) == 2 and calls[0] == calls[1]
    await pg.evaluate("advanceRetry(299000)")
    await still(pg)
    assert await card.locator('[data-async-error]').inner_text() == "Cove 正在恢复这个会话，稍后再试"
    assert await card.locator("textarea").input_value() == "keep this"


CASES = {
    "D198": (
        "docked Session.todos step checklist, non-blocking delivery=async replies/questions, blocking card priority, and terminal turn failure outside Worked for",
        stream_v9,
    ),
}
