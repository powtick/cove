"""An automation's page on desktop: its runs, and what it leaves alone in other domains or while its hub is out of reach."""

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
            box = await rows.nth(at).bounding_box()
            await p.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            await still(p)

        await press(0)
        assert await p.evaluate(SIDE) == [694, 694, "a01"], await p.evaluate(SIDE)
        assert await p.evaluate(SHOWN) == [0]
        await shot(p, "run-beside")
        # Another run takes its place, with its row the current one; the page stays.
        await press(2)
        assert await p.evaluate(SIDE) == [694, 694, "a04"] and await p.evaluate(SHOWN) == [2]

        # Esc closes the drawer first, then the page; Forward opens it again.
        await p.evaluate("document.activeElement?.blur()")
        await p.keyboard.press("Escape")
        await still(p)
        assert await p.evaluate(f"[{ST}.task, !!document.querySelector('[data-beside]')]") == ["t1", False]
        await p.keyboard.press("Meta+BracketRight")
        await still(p)
        assert (await p.evaluate(SIDE))[2] == "a04", "forward opens it again"
        await p.keyboard.press("Meta+BracketLeft")
        await p.keyboard.press("Meta+BracketLeft")
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", None]

        # From a bar in the list, with the list still there.
        bars = p.get_by_role("button", name="最近").first
        box = await bars.bounding_box()
        await p.mouse.move(box["x"] + box["width"] - 8, box["y"] + box["height"] / 2)
        await still(p)
        await p.mouse.down()
        await p.mouse.up()
        await still(p)
        assert await p.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", None]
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
