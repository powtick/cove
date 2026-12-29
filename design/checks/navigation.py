"""Enabled states shared by the desktop native menus and shortcuts (flows §18), and the bars that move the window."""

from harness import open_desktop, still

STATE = "window.coveDebug.state()"
# Controls the pointer never reaches in the app: their middle is in an area that moves the window, with no `no-drag` over it.
# A browser presses them all the same. What is covered or scrolled away does not count.
DRAGGED = """(() => {
  const areas = { drag: [], 'no-drag': [] };
  for (const e of document.querySelectorAll('*')) areas[getComputedStyle(e).getPropertyValue('app-region')]?.push(e.getBoundingClientRect());
  const within = (rects, x, y) => rects.some((r) => x >= r.left && x < r.right && y >= r.top && y < r.bottom);
  const controls = 'button, a[href], input, textarea, select, [role=radio], [role=tab], [role=button], [role=switch], [role=combobox]';
  return { bars: areas.drag.length, dragged: [...document.querySelectorAll(controls)].filter((e) => {
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return within(areas.drag, x, y) && !within(areas['no-drag'], x, y) && e.contains(document.elementFromPoint(x, y));
  }).map((e) => e.getAttribute('aria-label') ?? e.innerText) };
})()"""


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


async def pressable(browser, base):
    """Every module in both widths, with a session next to the ones that open it there: nothing to press lies in the window's bar unmarked."""
    for width in (1440, 700):
        pg = await open_desktop(browser, base, "data=topics", width, 900)
        for module in ("topics", "sessions", "inbox", "tasks", "plugins", "devices", "settings"):
            await pg.evaluate(f"{STATE}.setModule('{module}')")
            await still(pg)
            seen = [await pg.evaluate(DRAGGED)]
            if module == "inbox":
                await pg.locator("[data-entry] > button[data-row]").first.click()
                await pg.locator("[data-beside]").wait_for()
                await still(pg)
                seen.append(await pg.evaluate(DRAGGED))
                await pg.evaluate(f"{STATE}.closeBeside()")
            assert all(at["bars"] and at["dragged"] == [] for at in seen), (width, module, seen)
        assert not pg.errors, pg.errors
        await pg.context.close()
