"""Device-specific choices and target identity in the desktop scheduled task form."""

from contextlib import asynccontextmanager

from harness import ST, open_desktop, still


@asynccontextmanager
async def form(browser, base, query, *, prefer_codex=False):
    query = f"module=tasks&still=1&{query}"
    p = await open_desktop(browser, base, query)
    try:
        p.set_default_timeout(3500)
        if prefer_codex:
            await p.evaluate(f"{ST}.openSettings('general')")
            await p.get_by_role("button", name="默认 agent", exact=True).click()
            await p.get_by_role("menuitem", name="Codex", exact=True).click()
            await p.evaluate(f"{ST}.setModule('tasks')")
            await still(p)
        await p.get_by_role("button", name="新建定时任务").first.click()
        await still(p)
        yield p
        assert not p.errors, p.errors
    finally:
        await p.close()


async def choices(p, field):
    await p.locator(f'main [aria-label="{field}"]').click()
    rows = p.get_by_role("menuitem")
    await rows.first.wait_for()
    await still(p)
    return rows


async def agents(browser, base):
    field = 'main [aria-label="agent"]'
    # The first lab machine in the worst sample only has Claude.
    async with form(browser, base, "domain=lab&data=worst", prefer_codex=True) as p:
        assert await p.locator(field).inner_text() == "Claude Code"
    # build-01 has a signed-out Codex and no Antigravity. build-02 only has Claude.
    async with form(browser, base, "domain=lab", prefer_codex=True) as p:
        initial = await p.locator(field).inner_text()
        assert initial == "Codex", initial
        for machine, current in [("build-01", "Claude Code"), ("build-01", "Codex"), ("build-02", "Claude Code")]:
            if current != "Codex":
                rows = await choices(p, "设备")
                await rows.filter(has_text=machine).click()
                await still(p)
            rows = await choices(p, "agent")
            names = ["Claude Code"]
            if machine == "build-01":
                names.append("Codex")
            names.append("终端")
            actual = await rows.evaluate_all("""rs => rs.map(r => [
              r.textContent.trim(), !!r.querySelector('.size-mark svg'),
              !!r.querySelector('.lucide-check'),
              r.matches(':disabled,[aria-disabled=true],[data-disabled]') || getComputedStyle(r).opacity !== '1'
            ])""")
            assert actual == [[name, True, name == current, False] for name in names], actual
            await rows.filter(has_text="Codex" if machine == "build-01" else current).click()
            await still(p)


async def clones(browser, base):
    async with form(browser, base, "data=empty") as p:
        async def folder(checked):
            rows = await choices(p, "目录")
            assert await rows.all_text_contents() == ["harbor", "harbor"]
            marks = await rows.evaluate_all("rs => rs.map(r => !!r.querySelector('.lucide-check'))")
            assert marks == checked, marks
            await rows.last.click()
            await still(p)

        await folder([True, False])
        await p.locator('main input[aria-label="名称"]').fill("Check copy")
        await p.locator('main textarea[aria-label="第一条消息"]').fill("Check")
        await p.get_by_role("button", name="保存", exact=True).click()
        await p.get_by_role("button", name="编辑", exact=True).click()
        await still(p)
        await folder([False, True])
        await p.get_by_role("button", name="保存", exact=True).click()
        await p.get_by_role("button", name="立即运行").click()
        await still(p)
        snap = ST + ".snap"
        assert await p.evaluate(snap + ".sessions.map(s => [s.project, s.branch])") == [["harbor-copy", "main"]]
        assert await p.evaluate(snap + ".worktrees.filter(w => w.machine === 'mini').length") == 2


async def narrow(browser, base):
    p = await open_desktop(browser, base, "module=tasks&lang=en&data=worst", width=400)
    try:
        p.set_default_timeout(3500)
        await p.evaluate("window.coveDebug.tasks().newTask()")
        await still(p)
        clipped = await p.locator('main button[aria-haspopup] .truncate').evaluate_all("""els =>
          els.filter(e => ['Claude Code', 'Asia/Shanghai'].includes(e.textContent))
             .map(e => [e.textContent,e.scrollWidth > e.clientWidth])""")
        assert clipped == [["Asia/Shanghai", False], ["Claude Code", False]], clipped
        assert not p.errors, p.errors
    finally:
        await p.close()


async def empty_models(browser, base):
    async with form(browser, base, "domain=lab") as p:
        rows = await choices(p, "设备")
        await rows.filter(has_text="build-01").click()
        await still(p)
        rows = await choices(p, "agent")
        await rows.filter(has_text="Codex").click()
        await still(p)
        task = await p.locator('main [aria-label="模型"]').count()
        await p.reload()
        await p.wait_for_function("() => !!window.coveDebug")
        await p.evaluate(f"{ST}.setModule('sessions'); {ST}.newSession({{kind:'session', id:'s12'}})")
        await p.locator('main [aria-label="agent"]').click()
        await p.get_by_role("menuitem", name="Codex").click()
        await still(p)
        new = await p.locator('main [aria-label="模型"]').count()
        await p.get_by_role("textbox", name="提示词").fill("empty")
        await p.keyboard.press("Enter")
        await still(p)
        calls = await p.evaluate("window.coveDebug.log().filter(x => x.action === 'create')")
        assert task == new == 0 and len(calls) == 1, (task, new, calls)
        assert calls[0]["machine"] == "build-01" and calls[0]["agent"] == "codex", calls
        assert not {"model", "service", "effort"}.intersection(calls[0]), calls


async def remember_model(browser, base):
    async with form(browser, base, "") as p:
        field = 'main [aria-label="模型"]'
        await p.locator(field).click()
        await still(p)
        for name in ["deepseek-flash", "max"]:
            await p.get_by_role("menuitem", name=name, exact=True).last.click()
            await still(p)
        assert "deepseek-flash max" in await p.locator(field).inner_text()
        await p.reload()
        await p.wait_for_function("() => !!window.coveDebug")
        await p.evaluate(f"{ST}.setModule('sessions'); {ST}.newSession({{kind:'session', id:'s01'}})")
        await still(p)
        pill = await p.locator(field).inner_text()
        assert pill == "deepseek-flash max", pill


async def stale_model(browser, base):
    async with form(browser, base, "data=worst") as p:
        field = 'main [aria-label="模型"]'
        agent = "claude-code"
        results = []
        for service, model in (("deleted", "deepseek-flash"), ("p1", "gone"), ("p1", "deepseek-flash")):
            await p.evaluate("""([agent, service, model]) => localStorage.setItem("cove.model." + agent,
              JSON.stringify({service, model, effort: "gone"}))""", [agent, service, model])
            await p.reload()
            await p.get_by_role("button", name="新建定时任务").first.click()
            await still(p)
            results.append((await p.locator(field).inner_text()).splitlines()[-1])
        rows = await choices(p, "设备")
        await rows.filter(has_text="build-server").click()
        await still(p)
        await p.locator(field).click()
        await still(p)
        menu = await p.locator("[role=menu]").first.inner_text()
        assert "DeepSeek" in menu and "订阅" not in menu and "Opus" not in menu, menu
        assert results == ["Opus 5.5 high", "Opus 5.5 high", "deepseek-flash high"], results
        await p.keyboard.press("Escape")
        await still(p)
        rows = await choices(p, "agent")
        await rows.filter(has_text="Antigravity").click()
        await still(p)
        assert await p.locator(field).count() == 1, "An unknown login must keep subscription models"


async def desktop_model_size(browser, base):
    p = await open_desktop(browser, base, "data=worst", 400, 800)
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{ST}.newSession(null)")
        await still(p)
        model = p.locator('main [aria-label="模型"]')
        await model.click()
        await p.get_by_role("menuitem", name="moonshotai/", exact=False).click()
        await still(p)
        fits = """el => {
            const box = el.closest('.composer-actions, label').getBoundingClientRect();
            const button = el.getBoundingClientRect();
            const send = el.closest('.composer-actions')?.querySelector('[aria-label="发送"]')?.getBoundingClientRect();
            return el.textContent.includes('moonshotai/') && el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight && button.left >= box.left && button.right <= box.right + 1 &&
              (!send || (send.left >= button.right && send.right <= box.right + 1 && send.width >= 32));
        }"""
        composer = await model.evaluate(fits)
        await p.evaluate(f"{ST}.setModule('tasks'); window.coveDebug.tasks().newTask()")
        await still(p)
        task = await model.evaluate(fits)
        assert composer and task and not p.errors, (composer, task, p.errors)
    finally:
        await p.close()


async def agent_login(browser, base):
    results = []
    for dataset in ("demo", "empty"):
        async with form(browser, base, "data=" + dataset) as p:
            rows = await choices(p, "设备")
            await rows.filter(has_text="MacBook Pro").click()
            await still(p)
            rows = await choices(p, "agent")
            await rows.filter(has_text="Antigravity").click()
            await still(p)
            field = 'main [aria-label="模型"]'
            count = await p.locator(field).count()
            await p.evaluate(f"{ST}.setModule('devices'); {ST}.openDrawer({{kind:'card',role:'node',id:'mbp',page:'agents'}})")
            await still(p)
            row = p.locator('[data-agent-row="agy"]').last
            results.append((count, "已登录" in await row.inner_text(), "未登录" in await row.inner_text(),
                            await row.get_by_role("button", name="登录", exact=True).count()))
    assert results == [(1, True, False, 0), (0, False, True, 1)], results
