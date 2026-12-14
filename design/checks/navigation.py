"""Enabled states shared by the desktop native menus and shortcuts (flows §18)."""

from harness import open_desktop, still

STATE = "window.coveDebug.state()"


async def navigation(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    await still(pg)

    async def enabled(back, forward):
        actual = await pg.evaluate("window.coveDebug.navigation()")
        assert actual == {"back": back, "forward": forward}, actual

    async def key(direction):
        await pg.keyboard.press("Meta+BracketLeft" if direction == "back" else "Meta+BracketRight")
        await still(pg)

    await enabled(False, False)
    start = await pg.evaluate(f"[{STATE}.module, {STATE}.detail, {STATE}.log.length]")
    await key("back")
    await key("forward")
    assert await pg.evaluate(f"[{STATE}.module, {STATE}.detail, {STATE}.log.length]") == start
    await pg.evaluate(f"{STATE}.openDrawer({{kind:'card',role:'node',id:'mini',page:'agents'}})")
    await still(pg)
    await enabled(True, False)
    await key("back")
    assert (await pg.evaluate(f"{STATE}.drawer")) == {"kind": "card", "role": "node", "id": "mini"}
    await enabled(True, True)
    await key("back")
    await enabled(False, True)
    assert await pg.evaluate(f"{STATE}.drawer") is None
    await key("forward")
    await enabled(True, True)
    await key("forward")
    await enabled(True, False)
    assert await pg.evaluate(f"{STATE}.drawer.page") == "agents"
    await key("back")
    await pg.evaluate(f"{STATE}.setModule('tasks')")
    await enabled(False, False)
    await key("back")
    assert await pg.evaluate(f"{STATE}.module") == "tasks"
    await pg.evaluate(f"{STATE}.openSession('s01'); {STATE}.jump('s04',null)")
    await enabled(True, False)
    await key("back")
    assert await pg.evaluate(f"{STATE}.detail.id") == "s01"
    assert await pg.evaluate(f"{STATE}.backTo") is None
    await enabled(False, True)
    await key("forward")
    assert await pg.evaluate(f"{STATE}.detail.id") == "s04"
    await enabled(True, False)
    await key("back")
    await pg.evaluate(f"{STATE}.openSession('s07')")
    await enabled(False, False)
    await key("forward")
    assert await pg.evaluate(f"{STATE}.detail.id") == "s07"
    await pg.evaluate(f"{STATE}.jump('s04',null); {STATE}.openSession('s07')")
    await enabled(False, False)
    assert not pg.errors, pg.errors
    await pg.close()

    pg = await open_desktop(browser, base, "theme=light&host=browser", width=400)
    await pg.evaluate(f"{STATE}.openSession('s01')")
    await still(pg)
    await enabled(True, False)
    await pg.keyboard.press("Alt+ArrowLeft")
    await still(pg)
    assert await pg.evaluate(f"{STATE}.page") == "list"
    await enabled(False, True)
    await pg.keyboard.press("Alt+ArrowRight")
    await still(pg)
    assert await pg.evaluate(f"{STATE}.page") == "detail"
    await enabled(True, False)
    await pg.evaluate(f"{STATE}.openSettings('about')")
    await enabled(True, False)
    await pg.keyboard.press("Alt+ArrowLeft")
    await still(pg)
    await enabled(False, True)
    await pg.keyboard.press("Alt+ArrowRight")
    await still(pg)
    assert await pg.evaluate(f"{STATE}.settingsPage") == "group"
    assert not pg.errors, pg.errors
    await pg.close()
