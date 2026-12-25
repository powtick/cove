"""An automation's page on desktop: its runs, and what it leaves alone in other domains or while its hub is out of reach."""

from harness import ST, open_desktop, still


async def runs(browser, base):
    """A queued run that writes to a session is cancelled without opening it; pressed elsewhere, its row opens it."""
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
        state = await p.evaluate(f"[{ST}.module, {ST}.detail.id]")
        assert state == ["sessions", "s03"] and not p.errors, (state, p.errors)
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
