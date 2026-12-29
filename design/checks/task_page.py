"""The automations on desktop: their list, a page's runs, and what they leave alone in other domains or while a hub is out of reach."""

import os

from harness import ST, open_desktop, still

SHOTS = os.environ.get("SHOTS")


async def shot(p, name):
    if SHOTS:
        await p.screenshot(path=f"{SHOTS}/{name}.png")


async def runs(browser, base):
    """A queued run that writes to a session is cancelled without opening it; pressed elsewhere, its row opens it in the drawer."""
    p = await open_desktop(browser, base, "module=tasks&still=1")
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{ST}.openTask('t2')")
        await still(p)
        rows = p.get_by_role("region", name="运行记录").locator("li")
        first = rows.first
        assert await first.locator("button button").count() == 0, "a button inside a button"
        assert await first.get_attribute("data-task-run") == "queued"
        await first.get_by_role("button", name="取消排队").click()
        await still(p)
        assert await p.evaluate(f"{ST}.module") == "tasks", "cancelling opened the session"
        assert await first.get_attribute("data-task-run") == "skipped"
        box = await first.bounding_box()
        await p.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        await still(p)
        state = await p.evaluate(f"[{ST}.module, {ST}.task, document.querySelector('[data-beside]')?.dataset.beside]")
        assert state == ["tasks", "t2", "s03"] and not p.errors, (state, p.errors)
    finally:
        await p.close()


SIDE = "[document.querySelector('.task-page')?.getBoundingClientRect().width, document.querySelector('[data-beside]')?.getBoundingClientRect().width, document.querySelector('[data-beside]')?.dataset.beside].map((x) => typeof x === 'number' ? Math.round(x) : x ?? null)"
SHOWN = "[...document.querySelectorAll('.run-row[data-shown]')].map((e) => [...e.parentElement.children].indexOf(e))"


async def beside(browser, base):
    """A run's session opens next to the automations, from its row and from its bar; Back, Esc and × close it before anything else; one button leads to the sessions page."""
    p = await open_desktop(browser, base, "module=tasks&still=1", 1440, 900)
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{ST}.openTask('t1')")
        await still(p)
        rows = p.get_by_role("region", name="运行记录").locator("li")

        async def press(at):
            await rows.nth(at).scroll_into_view_if_needed()
            box = await rows.nth(at).bounding_box()
            await p.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            await still(p)

        await press(0)
        assert await p.evaluate(SIDE) == [684, 440, "a01"], await p.evaluate(SIDE)
        assert await p.evaluate(SHOWN) == [0]
        await shot(p, "run-beside")
        # Another run takes its place, with its row the current one; the page stays.
        await press(2)
        assert await p.evaluate(SIDE) == [684, 440, "a04"] and await p.evaluate(SHOWN) == [2]

        # Esc closes the drawer and leaves the page; Forward opens it again, Back closes it, and there is no way further back.
        await p.evaluate("document.activeElement?.blur()")
        await p.keyboard.press("Escape")
        await still(p)
        assert await p.evaluate(f"[{ST}.task, !!document.querySelector('[data-beside]')]") == ["t1", False]
        await p.keyboard.press("Meta+BracketRight")
        await still(p)
        assert (await p.evaluate(SIDE))[2] == "a04", "forward opens it again"
        await p.keyboard.press("Meta+BracketLeft")
        await p.keyboard.press("Meta+BracketLeft")
        await p.keyboard.press("Escape")
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.task, !!document.querySelector('[data-beside]')]") == ["tasks", "t1", False]

        # From a bar in the list, another automation's page comes with it.
        await p.evaluate(f"{ST}.openTask('t2')")
        await still(p)
        bars = p.get_by_role("button", name="最近").first
        box = await bars.bounding_box()
        await p.mouse.move(box["x"] + box["width"] - 8, box["y"] + box["height"] / 2)
        await still(p)
        await p.mouse.down()
        await p.mouse.up()
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", "t1"]
        assert (await p.evaluate(SIDE))[2] == "a01", "the bar opened nothing"
        await p.mouse.move(10, 600)
        await still(p)
        assert await p.locator(".run-bar[data-on]").count() == 1, "the bar of the run in the drawer is marked"
        await shot(p, "run-beside-list")

        # A session working in the drawer turns to its terminal, and opens on the sessions page as it is; the automations keep it.
        await p.evaluate(f"{ST}.openTask('t2')")
        await still(p)
        assert (await p.evaluate(SIDE))[2] == "a01", "another automation's page leaves the drawer alone"
        await press(2)
        await p.click("[data-beside] [aria-label=终端]")
        await still(p)
        await press(2)
        assert await p.evaluate(f"{ST}.topicViews.tasks.beside") == {"id": "s03", "face": "terminal"}, "pressed again it keeps its face"
        await p.click("[data-beside] [aria-label=在会话页打开]")
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.detail.id, {ST}.detail.face]") == ["sessions", "s03", "terminal"]
        await p.keyboard.press("Meta+4")
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", "t2"] and (await p.evaluate(SIDE))[2] == "s03"
        # Closed for good, its drawer goes with it.
        await p.evaluate(f"{ST}.close('s03')")
        await still(p)
        assert not await p.locator("[data-beside]").count() and not p.errors, p.errors
    finally:
        await p.close()
    # At any width the form's lines break as they do without the drawer: nothing in it moves down as it opens.
    p = await open_desktop(browser, base, "module=tasks&still=1", 1440, 900)
    try:
        tops = "[...document.querySelectorAll('main section')].map((e) => Math.round(e.getBoundingClientRect().top))"
        for width in (1728, 1440, 1400, 1399, 1280, 1136, 1135, 1000):
            await p.set_viewport_size({"width": width, "height": 900})
            await p.evaluate(f"{ST}.closeBeside()")
            await still(p)
            before = await p.evaluate(tops)
            await p.evaluate(f"{ST}.openBeside('a01')")
            await still(p)
            assert len(before) == 4 and await p.evaluate(tops) == before, (width, before, await p.evaluate(tops))
        assert not p.errors, p.errors
    finally:
        await p.close()
    # Without room for both the drawer lies over the page, which keeps its width.
    for width, page in ((840, 788), (400, 400)):
        p = await open_desktop(browser, base, "module=tasks&still=1", width, 800)
        try:
            p.set_default_timeout(3500)
            await p.evaluate(f"{ST}.openTask('t1')")
            await p.evaluate(f"{ST}.openBeside('a01')")
            await still(p)
            side = await p.evaluate(SIDE)
            assert side == [page, 400, "a01"], (width, side)
            await shot(p, f"run-beside-{width}")
            await p.click("[data-beside] [aria-label=关闭侧边的会话]")
            await still(p)
            assert await p.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", "t1"] and not await p.locator("[data-beside]").count()
            assert not p.errors, p.errors
        finally:
            await p.close()


ROWS = "[...document.querySelectorAll('[data-task-row]')].map((e) => e.dataset.taskRow)"


async def listed(browser, base):
    """The list leads: ↑ ↓ and Return, a row's menu, a new one in the domain under the pointer; a deleted one gives way to the first."""
    p = await open_desktop(browser, base, "module=tasks&still=1", 1440, 900)
    try:
        p.set_default_timeout(3500)
        rows, here = p.locator("[data-task-row]"), p.locator("[data-task-row]:has([aria-current=page])")
        assert await p.evaluate(ROWS) == ["t1", "t2", "t5", "t6", "t3", "t4"], "by domain"
        assert len({(await r.bounding_box())["height"] for r in await rows.all()}) == 1, "every row is as high"
        assert await here.get_attribute("data-task-row") == "t1", "with none opened yet the first one shows"
        await here.locator("[data-row]").focus()
        await p.keyboard.press("ArrowDown")
        await p.keyboard.press("ArrowDown")
        assert await here.get_attribute("data-task-row") == "t1", "the arrows only move the focus"
        await p.keyboard.press("Enter")
        await still(p)
        assert await here.get_attribute("data-task-row") == "t5" and await p.get_by_role("main", name="发布前检查").count() == 1

        async def menu(row, item):
            await p.locator(f"[data-task-row={row}]").click(button="right")
            await p.get_by_role("menuitem", name=item).click()
            await still(p)

        await menu("t1", "复制")
        copy = await here.get_attribute("data-task-row")
        assert copy not in ("t1", "t5") and await rows.count() == 7, "a copy opens"
        await menu(copy, "删除")
        await p.locator("[data-confirm]").get_by_role("button", name="删除", exact=True).click()
        await still(p)
        assert await here.get_attribute("data-task-row") == "t1" and await rows.count() == 6

        # One that is no longer there gives its page to the first one listed.
        await p.evaluate(f"{ST}.setModule('sessions')")
        await p.evaluate("window.coveDebug.tasks().openTask('gone')")
        await here.wait_for()
        assert await here.get_attribute("data-task-row") == "t1"

        # Another domain's “New”: only under the pointer, and the form is of that domain.
        lab = p.locator("[data-task-domain=lab]")
        acts = "document.querySelector('[data-task-domain=lab] .task-domain-acts').checkVisibility({ opacityProperty: true })"
        assert not await p.evaluate(acts)
        await lab.locator("h2").hover()
        assert await p.evaluate(acts)
        await lab.get_by_role("button", name="新建", exact=True).click()
        await still(p)
        assert await p.evaluate(f"{ST}.newTask.domain") == "lab" and await here.count() == 0
        assert not p.errors, p.errors
    finally:
        await p.close()
    # A single column: the list, then a page over it with Back.
    p = await open_desktop(browser, base, "module=tasks&still=1", 400, 800)
    try:
        p.set_default_timeout(3500)
        page, back = p.locator(".task-page"), p.get_by_role("button", name="返回")
        assert await rows_there(p) == 6 and await page.count() == 0 and await p.locator("[data-task-row] [aria-current]").count() == 0
        await p.locator("[data-task-row=t2] > button").click(position={"x": 60, "y": 10})
        await still(p)
        assert await rows_there(p) == 0 and await page.count() == 1
        await back.click()
        await still(p)
        assert await rows_there(p) == 6
        await p.get_by_role("button", name="新建自动化").click()
        await still(p)
        await page.get_by_role("button", name="取消", exact=True).click()
        await still(p)
        assert await rows_there(p) == 6 and await page.count() == 0, "Cancel leads back to the list"
        # What holds a whole domain is said on the page too, where the list is not next to it.
        await p.locator("[data-task-domain=studio]").get_by_role("button", name="全部暂停").click()
        await p.locator("[data-confirm]").get_by_role("button", name="全部暂停").click()
        await p.locator("[data-task-row=t2] > button").click(position={"x": 60, "y": 10})
        await still(p)
        assert await page.get_by_role("status").get_by_role("button", name="恢复", exact=True).count() == 1
        # The one looked at before is deleted meanwhile: what is being written stays.
        await p.evaluate("window.coveDebug.tasks().startTask({ domain: 'studio' })")
        await still(p)
        await p.evaluate("window.coveDebug.tasks().remove('t2')")
        await still(p)
        assert await page.get_by_role("button", name="创建", exact=True).count() == 1 and await rows_there(p) == 0
        assert not p.errors, p.errors
    finally:
        await p.close()


async def rows_there(p):
    return await p.locator("[data-task-row]").count()


async def domains(browser, base):
    """Opening another domain's automation closes the device drawer; out of its hub's reach, Resume and the examples are off."""
    p = await open_desktop(browser, base, "domain=studio&still=1")
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{ST}.openDrawer({{kind:'card',role:'node',id:'mbp',page:'agents'}}, 'studio')")
        await p.evaluate(f"{ST}.openTask('t3', 'lab')")
        await still(p)
        moved = await p.evaluate(f"[{ST}.domain, {ST}.drawer]")
        assert moved == ["lab", None], moved
        await p.evaluate(f"{ST}.openTask(null)")
        await still(p)
        await p.locator("[data-task-domain=studio] h2").hover()
        await p.locator("[data-task-domain=studio]").get_by_role("button", name="全部暂停").click()
        await p.locator("[data-confirm]").get_by_role("button", name="全部暂停").click()
        await p.evaluate(f"{ST}.openTask('t1', 'studio')")
        await still(p)
        resume = p.get_by_role("status").get_by_role("button", name="恢复", exact=True)
        assert await resume.is_enabled()
        await p.evaluate(f"{ST}.setConnection('hub')")
        await still(p)
        out = await p.evaluate(f"{ST}.snap.domains.filter((d) => d.hub).map((d) => d.id)")
        assert out == ["studio"], out
        assert await resume.is_disabled()
        assert not p.errors, p.errors
    finally:
        await p.close()
    p = await open_desktop(browser, base, "module=tasks&data=empty&still=1")
    try:
        p.set_default_timeout(3500)
        await p.evaluate(f"{ST}.setConnection('hub')")
        await still(p)
        examples = p.get_by_role("region", name="示例").get_by_role("button")
        off = [await b.is_disabled() for b in await examples.all()]
        assert len(off) == 7 and all(off) and not p.errors, (off, p.errors)
    finally:
        await p.close()
