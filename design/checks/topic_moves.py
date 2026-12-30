"""Desktop topic operations over the renderer's connected hub path, with controlled replies."""

import json
from pathlib import Path

from desktop_error_place import LIVE_INIT
from harness import still
from topics import shot, topic_menu


SEED = """async f => {
    const {live} = await import('/src/data/live.ts');
    const {useStore} = await import('/src/store.ts');
    const {CoveError} = await import('/src/data/link.ts');
    const hub = 'h-err';
    if (!live.store.getState().domains[hub]) await live.refresh();
    const domain = live.store.getState().domains[hub];
    const [mini, mbp] = f.devices;
    const ws = f.workspaces.find(w => w.device === mini.id);
    const main = f.sessions.find(s => s.device === mini.id && !s.archived_at);
    const ts = main.opened_at;
    const topic = {id:'billing', name:'账单导出', version:1, main_session:main.summary.id, open:1, closed:0, waiting:0,
        created_at:ts, updated_at:ts,
        home:{device:mini.id, device_name:mini.name, ready:true, path:'/tmp/billing', workspace:'home', files:'home-files'},
        repos:[{device:mini.id, device_name:mini.name, workspace:ws.id, path:ws.path, name:ws.name, removed:false}]};
    const link = live.link(hub);
    Object.defineProperty(link, 'ready', {get: () => true});
    const calls = [];
    const pending = [];
    const original = link.request.bind(link);
    link.request = async (method, params, ...args) => {
        if (method === 'hosts/list') return {hosts:f.hosts};
        if (method === '_cove/model/menu') return f.model_menus[params.agent][0];
        if (method === '_cove/topic/replace' || method === '_cove/topic/repos') {
            calls.push({method, params});
            return new Promise((resolve, reject) => pending.push({resolve, reject}));
        }
        return original(method, params, ...args);
    };
    const key = hub + '/' + topic.id;
    window.moves = {calls, topic, key, store:useStore, target:mbp.id,
        progress: copy => link.launches.progress({request_id:calls.at(-1).params.request_id, stage:'creating_session', copy}, Date.parse("2026-12-07T02:00:00Z")),
        fail: (name, data) => pending.shift().reject(new CoveError(name, data)),
        save: () => pending.shift().resolve({topic:{...topic, version:2}})};
    live.store.setState({domains: {[hub]: {...domain, ready:true, loaded:true, hello:f.hello,
        synced:{...domain.synced, sessions:'live', devices:'live', worktrees:'live', session_topics:'live', services:'live'},
        data: {...domain.data, domain:f.domain, providers:{}, devices:{[mini.id]:mini, [mbp.id]:mbp},
            workspaces:{[ws.id]:ws}, topics:{[topic.id]:topic},
            sessions:{[main.summary.id]:{...main, topic:topic.id}}}}}});
    useStore.getState().setModule('topics');
}"""


async def connected(browser, base):
    ctx = await browser.new_context(viewport={"width": 1152, "height": 750}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    pg.set_default_timeout(5000)
    try:
        await pg.clock.set_fixed_time("2026-12-07T02:00:03Z")
        await pg.add_init_script(LIVE_INIT)
        await pg.goto(base, wait_until="networkidle")
        await still(pg)
        fixture = Path(__file__).resolve().parents[2] / "tools/mock-hub/fixtures/default.json"
        await pg.evaluate(SEED, json.loads(fixture.read_text()))
        await still(pg)
        return pg
    except Exception:
        await ctx.close()
        raise


async def moving(browser, base):
    pg = await connected(browser, base)
    try:
        await pg.evaluate("moves.store.getState().replaceMain(moves.key)")
        await still(pg)
        await pg.locator("main").get_by_label("设备").click()
        await pg.get_by_role("menuitem", name="MacBook Pro").click()
        await still(pg)
        box = pg.locator("main textarea")
        await box.fill("接手导出")
        await box.press("Enter")
        await still(pg)
        calls = await pg.evaluate("moves.calls")
        assert len(calls) == 1 and calls[0]["method"] == "_cove/topic/replace", (calls, await pg.locator("body").inner_text(), pg.errors)
        assert await pg.evaluate("moves.calls[0].params.device === moves.target && moves.calls[0].params.replaces === moves.topic.main_session")
        await pg.evaluate("moves.progress({bytes:0,total_bytes:0})")
        await still(pg)
        await pg.get_by_text("正在复制主仓库", exact=True).wait_for()
        await pg.evaluate("moves.progress({bytes:1536})")
        await still(pg)
        assert "正在复制主仓库 · 1.5 KB" in await pg.locator("main").inner_text()
        await pg.evaluate("moves.progress({bytes:3072,total_bytes:4096})")
        await still(pg)
        assert "正在复制主仓库 · 75%" in await pg.locator("main").inner_text()
        await shot(pg, "copy-progress")
        await pg.evaluate("moves.fail('topic_home_failed',{device:moves.target,reason:'ENOSPC'})")
        await still(pg)
        error = pg.locator("[data-ops-error=new]")
        assert "硬盘空间不足" in await error.inner_text() and "ENOSPC" not in await error.inner_text()
        assert await box.input_value() == "接手导出"
        await shot(pg, "copy-failed")
        await box.press("Enter")
        await still(pg)
        assert await pg.evaluate("moves.calls.length === 2 && moves.calls[1].params.device === moves.target")
        await pg.evaluate("moves.fail('capability_missing',{device:moves.target})")
        await still(pg)
        assert "先更新「MacBook Pro」上的 Cove" in await error.inner_text()
        assert await box.input_value() == "接手导出"
        await shot(pg, "old-node")
        assert await pg.evaluate("moves.store.getState().snap.topics[0].main === 'h-err/' + moves.topic.main_session")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def separate_edits(browser, base):
    pg = await connected(browser, base)
    try:
        await topic_menu(pg, "h-err/billing", "仓库")
        note = pg.locator("[data-repo] input")
        await note.fill("第一版")
        await pg.get_by_role("button", name="主仓库").click()
        await still(pg)
        await pg.keyboard.press("Escape")
        await still(pg)
        await topic_menu(pg, "h-err/billing", "仓库")
        await note.fill("第二版")
        await pg.evaluate("moves.save()")
        await still(pg)
        assert await note.input_value() == "第二版" and not await pg.locator("[data-file-panel]").count()
        await pg.get_by_role("button", name="完成").click()
        await still(pg)
        for version in (2, 3):
            await pg.evaluate("v => moves.fail('conflict',{current:{...moves.topic, version:v}})", version)
            await still(pg)
        calls = await pg.evaluate("moves.calls")
        assert [c["params"]["version"] for c in calls] == [1, 1, 2], calls
        assert all(c["method"] == "_cove/topic/repos" and c["params"]["topic"] == "billing" for c in calls)
        assert [c["params"]["repos"][0]["note"] for c in calls] == ["第一版", "第二版", "第二版"]
        assert await note.input_value() == "第二版"
        assert "已在别处修改" in await pg.get_by_role("dialog").inner_text()
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


CASES = {
    "D288": ("a move reports progress and restores the draft on disk and capability errors", moving),
    "D289": ("an earlier save cannot close a new editor and a second conflict preserves the draft", separate_edits),
}
