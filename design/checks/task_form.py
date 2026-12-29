"""The automation dialog on desktop: device-specific choices, what a saved one points at, and its fields."""

from contextlib import asynccontextmanager

from harness import ST, open_desktop, still

TASKS = "window.coveDebug.tasks()"
BOX = "[role=dialog]"


async def open_new(p):
    await p.evaluate(f"{ST}.setModule('tasks'); {TASKS}.openEditor({{ id: null, domain: {ST}.domain }})")
    await p.locator(BOX).wait_for()
    await still(p)


@asynccontextmanager
async def form(browser, base, query, *, prefer_codex=False):
    p = await open_desktop(browser, base, f"module=tasks&still=1&{query}")
    try:
        p.set_default_timeout(3500)
        if prefer_codex:
            await p.evaluate(f"{ST}.openSettings('general')")
            await p.get_by_role("button", name="默认 agent", exact=True).click()
            await p.get_by_role("menuitem", name="Codex", exact=True).click()
        await open_new(p)
        yield p
        assert not p.errors, p.errors
    finally:
        await p.close()


async def choices(p, field):
    await p.locator(f'{BOX} [aria-label="{field}"]').click()
    rows = p.get_by_role("menuitem")
    await rows.first.wait_for()
    await still(p)
    return rows


async def pick(p, field, name):
    rows = await choices(p, field)
    await rows.filter(has_text=name).first.click()
    await still(p)


def pill(p, field):
    return p.locator(f'{BOX} [aria-label="{field}"]')


async def agents(browser, base):
    # The first lab machine in the worst sample only has Claude.
    async with form(browser, base, "domain=lab&data=worst", prefer_codex=True) as p:
        assert await pill(p, "agent").inner_text() == "Claude Code"
    # build-01 has a signed-out Codex and no Antigravity.
    async with form(browser, base, "domain=lab", prefer_codex=True) as p:
        initial = await pill(p, "agent").inner_text()
        assert initial == "Codex", initial
        await pick(p, "设备", "build-01")
        assert await pill(p, "agent").inner_text() == "Codex", "an installed agent stays through a change of device"
        for current in ("Codex", "Claude Code"):
            await pick(p, "agent", current)
            rows = await choices(p, "agent")
            actual = await rows.evaluate_all("""rs => rs.map(r => [
              r.textContent.trim(), !!r.querySelector('.size-mark svg'),
              !!r.querySelector('.lucide-check'),
              r.matches(':disabled,[aria-disabled=true],[data-disabled]') || getComputedStyle(r).opacity !== '1'
            ])""")
            assert actual == [[name, True, name == current, False] for name in ("Claude Code", "Codex", "终端")], actual
            await p.keyboard.press("Escape")
            await still(p)


async def clones(browser, base):
    async with form(browser, base, "data=empty") as p:
        async def second():
            await p.locator(f'{BOX} [aria-label="项目"]').click()
            rows = p.get_by_role("menuitem", name="harbor")
            await rows.first.wait_for()
            await still(p)
            marks = await rows.evaluate_all("rs => rs.map(r => !!r.querySelector('.lucide-check'))")
            await rows.last.click()
            await still(p)
            return marks

        assert await second() == [True, False]
        await p.get_by_role("textbox", name="提示词").fill("Check the copy")
        await p.get_by_role("button", name="创建", exact=True).click()
        await still(p)
        assert await p.locator(BOX).count() == 0
        # Without a name of its own it takes the first words of what it does.
        await p.get_by_role("button", name="Check the copy").click()
        await still(p)
        await p.get_by_role("button", name="执行").click()
        await still(p)
        assert await second() == [False, True]
        await p.get_by_role("button", name="保存", exact=True).click()
        await still(p)
        await p.get_by_role("button", name="立即运行").click()
        await still(p)
        snap = ST + ".snap"
        assert await p.evaluate(snap + ".sessions.map(s => [s.project, s.branch])") == [["harbor-copy", "main"]]
        assert await p.evaluate(snap + ".worktrees.filter(w => w.machine === 'mini').length") == 2


async def narrow(browser, base):
    p = await open_desktop(browser, base, "module=tasks&lang=en&data=worst", width=400)
    try:
        p.set_default_timeout(3500)
        await open_new(p)
        clipped = await p.locator(f'{BOX} button[aria-haspopup] .truncate').evaluate_all("""els =>
          els.filter(e => ['Weekdays', 'UTC', 'Queue'].includes(e.textContent))
             .map(e => [e.textContent, e.scrollWidth > e.clientWidth])""")
        assert clipped == [["Weekdays", False], ["UTC", False], ["Queue", False]], clipped
        fits = await p.locator(BOX).evaluate("e => [...e.querySelectorAll('*')].every(x => x.scrollWidth <= e.clientWidth + 1)")
        assert fits
        assert not p.errors, p.errors
    finally:
        await p.close()


async def empty_models(browser, base):
    async with form(browser, base, "domain=lab") as p:
        await pick(p, "设备", "build-01")
        await pick(p, "agent", "Codex")
        task = await pill(p, "模型").count()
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
        await pill(p, "模型").click()
        await still(p)
        for name in ["deepseek-flash", "max"]:
            await p.get_by_role("menuitem", name=name, exact=True).last.click()
            await still(p)
        assert "deepseek-flash max" in await pill(p, "模型").inner_text()
        await p.reload()
        await p.wait_for_function("() => !!window.coveDebug")
        await p.evaluate(f"{ST}.setModule('sessions'); {ST}.newSession({{kind:'session', id:'s01'}})")
        await still(p)
        shown = await p.locator('main [aria-label="模型"]').inner_text()
        assert shown == "deepseek-flash max", shown


async def stale_model(browser, base):
    async with form(browser, base, "data=worst") as p:
        agent = "claude-code"
        results = []
        for service, model in (("deleted", "deepseek-flash"), ("p1", "gone"), ("p1", "deepseek-flash")):
            await p.evaluate("""([agent, service, model]) => localStorage.setItem("cove.model." + agent,
              JSON.stringify({service, model, effort: "gone"}))""", [agent, service, model])
            await p.reload()
            await p.wait_for_function("() => !!window.coveDebug")
            await open_new(p)
            results.append((await pill(p, "模型").inner_text()).splitlines()[-1])
        await pick(p, "设备", "build-server")
        await pill(p, "模型").click()
        await still(p)
        menu = await p.locator("[role=menu]").first.inner_text()
        assert "DeepSeek" in menu and "订阅" not in menu and "Opus" not in menu, menu
        assert results == ["Opus 5.5 high", "Opus 5.5 high", "deepseek-flash high"], results
        await p.keyboard.press("Escape")
        await still(p)
        await pick(p, "agent", "Antigravity")
        assert await pill(p, "模型").count() == 1, "An unknown login must keep subscription models"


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
            const box = el.closest('.composer-actions').getBoundingClientRect();
            const button = el.getBoundingClientRect();
            const send = el.closest('.composer-actions').querySelector('[aria-label="发送"]')?.getBoundingClientRect();
            return el.textContent.includes('moonshotai/') && el.scrollWidth <= el.clientWidth &&
              el.scrollHeight <= el.clientHeight && button.left >= box.left && button.right <= box.right + 1 &&
              (!send || (send.left >= button.right && send.right <= box.right + 1 && send.width >= 32));
        }"""
        composer = await model.evaluate(fits)
        await open_new(p)
        task = await pill(p, "模型").evaluate(fits)
        assert composer and task and not p.errors, (composer, task, p.errors)
    finally:
        await p.close()


async def agent_login(browser, base):
    results = []
    for dataset in ("demo", "empty"):
        async with form(browser, base, "data=" + dataset) as p:
            await pick(p, "设备", "MacBook Pro")
            await pick(p, "agent", "Antigravity")
            count = await pill(p, "模型").count()
            await p.keyboard.press("Escape")
            await p.locator("[data-confirm]").get_by_role("button", name="放弃", exact=True).click()
            await p.evaluate(f"{ST}.setModule('devices'); {ST}.openDrawer({{kind:'card',role:'node',id:'mbp',page:'agents'}})")
            await still(p)
            row = p.locator('[data-agent-row="agy"]').last
            results.append((count, "已登录" in await row.inner_text(), "未登录" in await row.inner_text(),
                            await row.get_by_role("button", name="登录", exact=True).count()))
    assert results == [(1, True, False, 0), (0, False, True, 1)], results


async def sessions(browser, base):
    """What was written stays through every choice of session; one session runs one at a time; a terminal has none to go on in."""
    session, busy = "会话", "上一次运行未结束时"
    async with form(browser, base, "") as p:
        async def offered(field):
            rows = await choices(p, field)
            names = [name.strip() for name in await rows.all_inner_texts()]
            await p.keyboard.press("Escape")
            await still(p)
            return names

        text = p.get_by_role("textbox", name="提示词")
        await text.fill("核对操作字号")
        assert await text.evaluate("e => [getComputedStyle(e).fontSize, getComputedStyle(e).lineHeight]") == ["15px", "25px"]
        assert await offered(session) == ["每次新会话", "同一个会话"]
        assert (await offered(busy))[:3] == ["排队", "跳过", "并发 2 个"]
        await pick(p, busy, "并发 3 个")
        await pick(p, session, "同一个会话")
        assert await offered(busy) == ["排队", "跳过"] and await pill(p, busy).inner_text() == "排队"
        await pick(p, busy, "跳过")
        assert await text.input_value() == "核对操作字号"
        assert [await pill(p, x).count() for x in ("设备", "模型", "权限")] == [1, 1, 1]
        close = p.get_by_role("switch", name="关闭会话")
        await close.click()
        report = p.get_by_role("switch", name="结果放进收件箱")
        assert await report.get_attribute("aria-checked") == "true", "a run that went well comes into the inbox unless it is told not to"
        await report.click()
        # Enter is a new line: nothing is sent from here.
        await text.press("End")
        await text.press("Enter")
        assert await text.input_value() == "核对操作字号\n" and await p.locator(BOX).count() == 1
        await p.get_by_role("button", name="创建", exact=True).click()
        await still(p)
        saved = await p.evaluate(f"(({{ same, closes, quiet, full, parallel }}) => ({{ same, closes, quiet, full, parallel }}))({TASKS}.tasks.at(-1))")
        assert saved == {"same": True, "closes": True, "quiet": True, "full": "skip", "parallel": 1}, saved
        await p.get_by_role("button", name="核对操作字号").click()
        await still(p)
        page = await p.locator("main").inner_text()
        assert all(said in page for said in ("上一次运行未结束时跳过", "同一个会话", "成功后关闭会话", "结果不放进收件箱")), page
        await p.get_by_role("button", name="执行").click()
        await still(p)
        await pick(p, "agent", "终端")
        assert await offered(session) == ["每次新会话"] and await close.count() == 0 and await report.count() == 1
        await p.get_by_role("button", name="保存", exact=True).click()
        await still(p)
        saved = await p.evaluate(f"(({{ same, closes }}) => [same, closes])({TASKS}.tasks.at(-1))")
        assert saved == [False, False], saved


async def written(browser, base):
    """An automation made to write to a session offers that one, no other, next to the two choices, and can come back to it."""
    p = await open_desktop(browser, base, "module=tasks&still=1")
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{TASKS}.openEditor({{ id: 't2', domain: {ST}.domain }})")
        await p.locator(BOX).wait_for()
        await still(p)
        async def shown():
            return (await pill(p, "会话").inner_text()).replace("\n", "")

        before = await shown()
        assert before.startswith("发到「") and await pill(p, "设备").count() == 0
        assert await p.get_by_role("switch", name="关闭会话").count() == 0
        text = p.get_by_role("textbox", name="提示词")
        kept = await text.input_value()
        rows = await choices(p, "会话")
        offered = [name.strip() for name in await rows.all_inner_texts()]
        assert offered == ["每次新会话", "同一个会话", before], (offered, before)
        await rows.filter(has_text="同一个会话").click()
        await still(p)
        assert await pill(p, "设备").count() == 1 and await text.input_value() == kept
        await pick(p, "会话", before)
        assert await shown() == before and await pill(p, "设备").count() == 0
        assert not p.errors, p.errors
    finally:
        await p.close()


# One small file picked in the dialog's box.
PICK_FILE = """(() => {
    const picker = document.querySelector("[role=dialog] input[type=file]");
    Object.defineProperty(picker, "files", {value: [new File(["x"], "notes.txt", {type: "text/plain", lastModified: 0})], configurable: true});
    picker.dispatchEvent(new Event("change", {bubbles: true}));
    delete picker.files;
})()"""


async def leaving(browser, base):
    """Closing asks only while this opening has changes, a file alone included."""
    async with form(browser, base, "") as p:
        async def close():
            await p.locator(BOX).get_by_role("button", name="关闭", exact=True).click()
            await still(p)
            return await p.locator("[data-confirm]").count()

        async def discard():
            await p.locator("[data-confirm]").get_by_role("button", name="放弃", exact=True).click()
            await still(p)

        await p.get_by_role("textbox", name="名称").fill("临时")
        assert await close() == 1, "a changed name asks"
        await discard()
        await open_new(p)
        assert await close() == 0, "an untouched dialog closes at once, whatever the one before had"
        await open_new(p)
        await p.evaluate(PICK_FILE)
        await still(p)
        assert await close() == 1, "a file alone asks"
        await discard()
        await open_new(p)
        # A single time starts tomorrow, also when today's has passed; without a date it cannot be saved.
        await p.get_by_role("textbox", name="提示词").fill("核对")
        await pick(p, "重复", "一次")
        date = p.locator(f"{BOX} input[type=date]")
        now = await p.evaluate(f"new Intl.DateTimeFormat('en-CA', {{ timeZone: {ST}.snap.time_zone }}).format(new Date(Date.parse({ST}.snap.now) + 864e5))")
        assert await date.input_value() == now, (await date.input_value(), now)
        create = p.get_by_role("button", name="创建", exact=True)
        assert await create.is_enabled()
        await date.fill("")
        assert await create.is_disabled()
