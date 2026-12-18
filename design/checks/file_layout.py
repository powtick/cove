"""Desktop right panel width and enlarging (files.md §1): the file panel's and an attachment's left line dragged at
ordinary Mac window widths, the width remembered, and “Enlarge Preview” over the whole window and back."""

from file_session import EDITOR, PANEL, TREE, open_tree, session
from harness import ST, still

ATTACHMENT = "[data-attachment-page]"
CONV = "[data-scroll=conversation]"
WIDTH_KEY = "cove.desktop.panelWidth"
HTML = "/site/report.html"
FRAME = f"{PANEL} [data-file-view=html] iframe"
# The Mac's own apps for a file, as the desktop app's bridge answers them: Open is the default app's split button.
MAC_APPS = 'window.cove={os:"darwin",hub:{fileApps:async()=>({kind:"HTML",icon:null,default:{name:"Browser",path:"/sample/Browser.app",icon:null},others:[]})}};'


async def box(p, selector):
    return await p.locator(selector).first.bounding_box()


async def width(p, selector=PANEL):
    return round((await box(p, selector))["width"])


async def drag_line(p, dx, container=PANEL, at=0.5, release=True):
    """Press on the panel's visible left line itself (its border, not a hidden handle) and move by `dx`."""
    b = await box(p, container)
    x, y = b["x"], b["y"] + b["height"] * at
    assert await p.evaluate("([x, y]) => document.elementFromPoint(x, y)?.dataset.resizeEdge", [x, y]) == "left"
    await p.mouse.move(x, y)
    await p.mouse.down()
    await p.mouse.move(x + dx, y, steps=8)
    if release:
        await p.mouse.up()
        await still(p)


async def edge(p, container=PANEL):
    sep = p.locator(f"{container} [role=separator]")
    return {
        "min": int(await sep.get_attribute("aria-valuemin")),
        "max": int(await sep.get_attribute("aria-valuemax")),
        "cursor": await sep.evaluate("e => getComputedStyle(e).cursor"),
    }


async def stored(p):
    return await p.evaluate(f"localStorage.getItem({WIDTH_KEY!r})")


async def open_html(p):
    await p.locator(f'{TREE} [data-path$="/site"]').first.click()
    await p.locator(f'{TREE} [data-path$="{HTML}"]').first.click()
    await p.locator(FRAME).wait_for()
    await still(p)


async def labels(p, container=PANEL):
    return await p.locator(f"{container} header button").evaluate_all("bs => bs.map(b => b.getAttribute('aria-label') || b.textContent.trim())")


async def drag_sidebar(p, delta):
    b = await box(p, ".sidebar-panel [role=separator]")
    x, y = b["x"] + b["width"] / 2, b["y"] + 80
    await p.mouse.move(x, y)
    await p.mouse.down()
    await p.mouse.move(x + delta, y, steps=4)
    await p.mouse.up()
    await still(p)


async def desktop_drag(browser, base):
    async with session(browser, base, sid="s04", width=1440) as p:
        await open_tree(p)
        await still(p)
        # A default sidebar at 1440: 440 beside a 684 conversation, dragged as far as the conversation keeps 400.
        assert await width(p) == 440 and await width(p, CONV) == 684
        assert await edge(p) == {"min": 320, "max": 724, "cursor": "col-resize"}, await edge(p)
        await drag_line(p, -90)
        assert await width(p) == 530 and await stored(p) == "530"
        await drag_line(p, 180, at=0.2)
        assert await width(p) == 350 and await width(p, CONV) == 774
        # Against a limit it stops, the cursor points the way it can still go, and it moves back at once.
        await drag_line(p, -1000)
        assert await width(p) == 724 and await width(p, CONV) == 400 and (await edge(p))["cursor"] == "e-resize"
        await drag_line(p, 10)
        assert await width(p) == 714
        await drag_line(p, 1000)
        assert await width(p) == 320 and (await edge(p))["cursor"] == "w-resize"
        await drag_line(p, -10)
        assert await width(p) == 330
        sep = p.locator(f"{PANEL} [role=separator]")
        await sep.focus()
        await p.keyboard.press("ArrowLeft")
        assert await width(p) == 338
        await p.keyboard.press("ArrowRight")
        await p.keyboard.press("ArrowRight")
        assert await width(p) == 322 and await stored(p) == "322"
        await sep.dblclick()
        await still(p)
        assert await width(p) == 440 and await stored(p) == "440"
        # Over an HTML page the drag goes on over its frame, and the frame takes clicks again after it.
        await open_html(p)
        await drag_line(p, 160, at=0.4)
        assert await width(p) == 320
        assert await p.locator(FRAME).evaluate("f => getComputedStyle(f).pointerEvents") == "auto"
        await drag_line(p, -120, at=0.6)
        assert await width(p) == 440
        # A sidebar dragged wider (D191) keeps the panel docked and still leaves a drag range.
        await drag_sidebar(p, 120)
        assert await width(p, ".sidebar-panel") == 360 and await width(p) == 440 and await width(p, CONV) == 588
        assert (await edge(p))["max"] == 628
        await drag_line(p, -400)
        assert await width(p) == 628 and await width(p, CONV) == 400
        await drag_line(p, 308)
        assert await width(p) == 320
        await p.locator(".sidebar-panel [role=separator]").dblclick()
        # 1470: the same lines.
        await p.set_viewport_size({"width": 1470, "height": 800})
        await still(p)
        assert await edge(p) == {"min": 320, "max": 754, "cursor": "w-resize"}
        await drag_line(p, -210)
        assert await width(p) == 530


async def desktop_memory(browser, base):
    async with session(browser, base, sid="s04", width=1440) as p:
        await p.evaluate(f"localStorage.setItem({WIDTH_KEY!r}, '900')")
        await p.reload()
        await p.wait_for_function("() => !!window.coveDebug && document.querySelector('#root > *')")
        await p.evaluate(f"{ST}.openSession('s04')")
        await still(p)
        await open_tree(p)
        await still(p)
        # Shown as far as it fits; pressing it against that limit (pointer or keys) keeps the wider width.
        assert await width(p) == 724
        await drag_line(p, -60)
        await p.locator(f"{PANEL} [role=separator]").press("ArrowLeft")
        assert await width(p) == 724 and await stored(p) == "900"
        await p.set_viewport_size({"width": 1920, "height": 800})
        await still(p)
        assert await width(p) == 900
        await p.set_viewport_size({"width": 1440, "height": 800})
        await still(p)
        # Double-click resets even what is shown narrower than remembered.
        await p.locator(f"{PANEL} [role=separator]").dblclick()
        await still(p)
        assert await width(p) == 440 and await stored(p) == "440"
        await p.set_viewport_size({"width": 1920, "height": 800})
        await still(p)
        assert await width(p) == 440
        # A panel closed mid-drag (⌥⌘B) takes the drag along: its frame takes clicks once it is back.
        await p.set_viewport_size({"width": 1440, "height": 800})
        await open_html(p)
        await drag_line(p, -40, release=False)
        assert await p.locator(FRAME).evaluate("f => getComputedStyle(f).pointerEvents") == "none"
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.locator(PANEL).wait_for(state="detached")
        await p.mouse.up()
        await p.get_by_role("button", name="文件", exact=True).click()
        await p.locator(FRAME).wait_for()
        assert await p.locator(FRAME).evaluate("f => getComputedStyle(f).pointerEvents") == "auto"
        assert await p.evaluate("getComputedStyle(document.body).cursor") == "default"


async def covering(p, container):
    """The panel covers the whole window, alone: what is under it is out of sight and out of reach."""
    # Its bar starts after the window's controls and a unit of room, whatever the bar's own gap.
    after = await p.evaluate("""c => {
        const h = document.querySelector(c + ' header'), s = h.firstElementChild;
        const next = [...h.querySelectorAll('*')].find(e => !s.contains(e) && e.getBoundingClientRect().width > 0);
        return next.getBoundingClientRect().left - s.getBoundingClientRect().right;
    }""", container)
    assert after == 8, after
    view = await p.evaluate("[innerWidth, innerHeight]")
    b = await box(p, container)
    assert [round(b["x"]), round(b["y"]), round(b["width"]), round(b["height"])] == [0, 0, *view], (b, view)
    hidden = await p.evaluate("""(c) => ['nav', '.sidebar-panel', 'main .title-bar', '[data-scroll=conversation]'].map(s => {
        const e = document.querySelector(s);
        return e && [s, getComputedStyle(e).visibility, document.elementFromPoint(e.getBoundingClientRect().x + 20, e.getBoundingClientRect().y + 20)?.closest(c) !== null];
    }).filter(Boolean)""", container)
    assert all(v == "hidden" and covered for _, v, covered in hidden) and len(hidden) == 4, hidden
    assert await p.locator("main .title-bar[inert]").count() == 1 and await p.locator(CONV).evaluate("e => !!e.closest('[inert]')")
    assert await p.locator(f"{container} [role=separator]").count() == 0
    assert await p.locator(f"{container} header.drag").count() == 1


async def desktop_enlarge(browser, base):
    async with session(browser, base, sid="s04", width=1440) as p:
        await open_tree(p)
        await still(p)
        # Before × in the tree's bar; the panel, its frame and the conversation stay the same elements throughout.
        assert (await labels(p))[-2:] == ["放大预览", "关闭"], await labels(p)
        await p.evaluate(f"document.querySelector({CONV!r}).scrollTop = 120")
        scrolled = await p.evaluate(f"document.querySelector({CONV!r}).scrollTop")
        await p.evaluate(f"window.marks = [document.querySelector({PANEL!r}), document.querySelector({CONV!r})]")
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await covering(p, PANEL)
        assert (await labels(p))[-2:] == ["恢复右栏", "关闭"]
        assert await p.evaluate(f"document.activeElement === document.querySelector('{PANEL} header button[aria-label=恢复右栏]')")
        # Covered shortcuts do nothing: no face, sidebar, search or close behind it (interrupt: desktop_enlarge_covered).
        for key in ["Meta+Alt+Digit2", "Meta+Backslash", "Meta+KeyF", "Meta+KeyW"]:
            await p.keyboard.press(key)
        await still(p)
        st = await p.evaluate(f"(s => [s.detail.face, s.sidebar, s.searchOpen])({ST})")
        assert st == ["chat", "docked", False], st
        assert not await p.evaluate("window.coveDebug.log().filter(x => ['close', 'setFace'].includes(x.action))")
        # A menu takes Esc first; then Esc in the tree restores, at the remembered width.
        await p.locator(f'{TREE} [data-path$="/site"]').first.click(button="right")
        await p.get_by_role("menu").wait_for()
        await p.keyboard.press("Escape")
        await p.get_by_role("menu").wait_for(state="detached")
        await covering(p, PANEL)
        await p.locator(TREE).focus()
        await p.keyboard.press("Escape")
        await still(p)
        assert await width(p) == 440 and (await box(p, PANEL))["x"] == 1000 and await width(p, CONV) == 684
        assert await p.evaluate(f"window.marks[0] === document.querySelector({PANEL!r}) && window.marks[1] === document.querySelector({CONV!r})")
        assert await p.evaluate(f"document.querySelector({CONV!r}).scrollTop") == scrolled
        assert not await p.locator("main .title-bar[inert]").count() and await p.locator(f"{PANEL} [role=separator]").count() == 1
        # A file: the same frame before, while and after; a draft and its source view kept.
        await open_html(p)
        await p.evaluate(f"window.frame = document.querySelector({FRAME!r})")
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await covering(p, PANEL)
        assert await p.evaluate(f"window.frame === document.querySelector({FRAME!r})")
        await p.get_by_role("button", name="恢复右栏").click()
        await still(p)
        assert await width(p) == 440 and await p.evaluate(f"window.frame === document.querySelector({FRAME!r})")
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await p.get_by_role("button", name="源码", exact=True).click()
        await p.locator(EDITOR).click()
        await p.keyboard.press("Meta+ArrowDown")
        await p.keyboard.insert_text("<!-- draft -->")
        await p.locator(f"{PANEL} [data-dirty]").wait_for()
        # Esc in the editor restores too (it has no comparison open to fold first).
        await p.keyboard.press("Escape")
        await still(p)
        assert await width(p) == 440 and await p.locator(f"{PANEL} [data-dirty]").count() == 1
        assert "<!-- draft -->" in await p.locator(EDITOR).inner_text()
        assert not await p.evaluate("window.coveDebug.log().filter(x => x.action === 'fs/write')")
        # Its own session only: another session's panel opens beside its conversation, and coming back it is enlarged again.
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await p.evaluate(f"{ST}.openSession('s01')")
        await still(p)
        await open_tree(p)
        await still(p)
        assert await width(p) == 440 and (await labels(p))[-2:] == ["放大预览", "关闭"]
        assert await p.evaluate("getComputedStyle(document.querySelector('.sidebar-panel')).visibility") == "visible"
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.evaluate(f"{ST}.openSession('s04')")
        await still(p)
        await covering(p, PANEL)
        # Narrower than docking it is the details area as before (no enlarge, ‹ back); wide again it is enlarged again.
        await p.set_viewport_size({"width": 1439, "height": 800})
        await still(p)
        assert await box(p, PANEL) == await box(p, "main") and "放大预览" not in await labels(p) and "恢复右栏" not in await labels(p)
        assert await p.evaluate("getComputedStyle(document.querySelector('.sidebar-panel')).visibility") == "visible"
        await p.set_viewport_size({"width": 1440, "height": 800})
        await still(p)
        await covering(p, PANEL)
        # Closed while enlarged (asking first about the draft), it opens beside the conversation again.
        await p.locator(f"{PANEL} header [data-dirty]").click()
        await p.get_by_role("alertdialog").get_by_role("button", name="不保存").click()
        await p.locator(PANEL).wait_for(state="detached")
        await p.get_by_role("button", name="文件", exact=True).click()
        await p.locator(f"{PANEL} header").wait_for()
        await still(p)
        assert await width(p) == 440 and await p.evaluate("getComputedStyle(document.querySelector('.sidebar-panel')).visibility") == "visible"
        assert (await labels(p))[-2:] == ["放大预览", "关闭"]


async def desktop_enlarge_covered(browser, base):
    """What an enlarged panel covers takes nothing: a running session's ⌘., a fork preview's Esc and click-away."""
    async with session(browser, base, sid="s08", query="interrupt=hold", width=1440) as p:
        await open_tree(p)
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await p.keyboard.press("Meta+Period")
        await still(p)
        assert not await p.evaluate("window.coveDebug.log().filter(x => x.action === 'interrupt')")
        await p.keyboard.press("Escape")
        await still(p)
        await p.keyboard.press("Meta+Period")
        await still(p)
        assert [x["session"] for x in await p.evaluate("window.coveDebug.log().filter(x => x.action === 'interrupt')")] == ["s08"]
    async with session(browser, base, sid="s04", width=1440) as p:
        turn = p.locator('[data-turn="0"]')
        await turn.locator(".rounded-bubble").hover()
        await turn.get_by_role("button", name="从此处分叉").click()
        await p.locator("[data-stop-ok]").wait_for()
        # By keyboard, so nothing clicks away from the preview before the panel covers it.
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.locator(TREE).wait_for()
        await p.get_by_role("button", name="放大预览").focus()
        await p.keyboard.press("Enter")
        await still(p)
        await covering(p, PANEL)
        await p.locator(f'{TREE} [data-path$="/site"]').first.click()
        await p.keyboard.press("Escape")
        await still(p)
        assert await width(p) == 440 and await p.locator("[data-stop-ok]").count() == 1
        await p.keyboard.press("Escape")
        await still(p)
        assert await p.locator("[data-stop-ok]").count() == 0


async def desktop_attachment(browser, base):
    async with session(browser, base, sid="s15", width=1440) as p:
        await p.locator('main [data-letter] [data-attachment="deploy.csv"] button[title="deploy.csv"]').click()
        await p.locator(f"{ATTACHMENT} [data-file-view=table]").wait_for()
        await still(p)
        assert await width(p, ATTACHMENT) == 440
        await drag_line(p, -90, ATTACHMENT)
        assert await width(p, ATTACHMENT) == 530
        await drag_line(p, 180, ATTACHMENT)
        assert await width(p, ATTACHMENT) == 350
        assert (await labels(p, ATTACHMENT))[-2:] == ["放大预览", "关闭"]
        await p.get_by_role("button", name="源码", exact=True).click()
        await p.evaluate(f"window.page = document.querySelector({ATTACHMENT!r})")
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await covering(p, ATTACHMENT)
        assert "service,status" in await p.locator(f"{ATTACHMENT} {EDITOR}").inner_text()
        await p.get_by_role("button", name="恢复右栏").click()
        await still(p)
        assert await width(p, ATTACHMENT) == 350 and await p.evaluate(f"window.page === document.querySelector({ATTACHMENT!r})")
        await p.get_by_role("button", name="放大预览").click()
        await still(p)
        await p.keyboard.press("Escape")
        await still(p)
        assert await width(p, ATTACHMENT) == 350 and "service,status" in await p.locator(f"{ATTACHMENT} {EDITOR}").inner_text()


async def bar_fits(p, container, at):
    """Every control in the bar whole and inside the panel, and some of the name showing."""
    got = await p.evaluate(
        """(c) => {
        const s = document.querySelector(c).getBoundingClientRect(), h = document.querySelector(c + ' header');
        const parts = [...h.querySelectorAll('button, [data-open]:not([data-open=choose])')].map(e => e.getBoundingClientRect());
        return {cut: parts.filter(r => r.left < s.left || r.right > s.right - 1 || r.width < 16).length, overflow: h.scrollWidth - h.clientWidth,
          name: h.querySelector('[data-file-name]').getBoundingClientRect().width, close: [...h.querySelectorAll('button')].at(-1).getAttribute('aria-label')};
    }""",
        container,
    )
    assert got["cut"] == 0 and got["overflow"] <= 0 and got["name"] >= 30 and got["close"].startswith("关闭"), (at, got)


async def desktop_bars(browser, base):
    async with session(browser, base, sid="s04", width=1440) as p:
        await open_tree(p)
        await p.locator(f'{TREE} [data-path$="/site"]').first.click()
        await p.evaluate(MAC_APPS)
        await p.locator(f'{TREE} [data-path$="{HTML}"]').first.click()
        await p.locator(FRAME).wait_for()
        await p.locator(f"{PANEL} header [data-open=default]").wait_for()
        for target, dx in [(440, 0), (350, 90), (320, 30)]:
            await drag_line(p, dx) if dx else None
            assert await width(p) == target
            await bar_fits(p, PANEL, target)
        # The Open split shows only the app's icon in a compact bar, still named Open.
        assert await p.locator(f"{PANEL} header [data-open=default] button").first.get_attribute("title") == "Browser"
        assert "打开" in await p.locator(f"{PANEL} header [data-open=default]").inner_text()
        # A file no app takes by default: “Open With…” turns into an icon, still named so.
        await p.evaluate(MAC_APPS.replace('default:{name:"Browser",path:"/sample/Browser.app",icon:null},others:[]', 'default:null,others:[{name:"Browser",path:"/sample/Browser.app",icon:null}]'))
        assert await p.evaluate("window.coveDebug.openLink('s04', '/Users/mira/code/harbor.worktrees/feat-export-csv/docs/report.md')")
        choose = p.locator(f"{PANEL} header button:has([data-open=choose])")
        await choose.wait_for()
        assert await width(p) == 320 and await choose.get_attribute("aria-label") == "打开方式…"
        assert await choose.locator("svg").count() == 1 and "打开方式" not in await choose.inner_text()
        await bar_fits(p, PANEL, "320 without a default app")
    async with session(browser, base, sid="s15", width=1440) as p:
        await p.evaluate(MAC_APPS)
        await p.locator('main [data-letter] [data-attachment="deploy.csv"] button[title="deploy.csv"]').click()
        await p.locator(f"{ATTACHMENT} header [data-open=default]").wait_for()
        for target, dx in [(440, 0), (350, 90), (320, 30)]:
            await drag_line(p, dx, ATTACHMENT) if dx else None
            assert await width(p, ATTACHMENT) == target
            await bar_fits(p, ATTACHMENT, target)


CASES = {
    "D210": ("at 1440 the file panel's visible line drags 90 wider and 180 narrower, stops at 320 and where the conversation keeps 400 (cursor pointing back) and moves back at once; keys, double-click, over an HTML frame, a wider sidebar and 1470", desktop_drag),
    "D211": ("a width dragged in a wide window is shown as far as it fits and kept when a drag presses against that limit, double-click resets it, and a panel closed mid-drag leaves its frame clickable", desktop_memory),
    "D212": ("Enlarge Preview covers the whole window with the same panel, frame, draft and conversation position, leaves covered shortcuts alone, lets a menu take Esc first, restores with Esc or the button, stays with its session and gives way to a narrow window", desktop_enlarge),
    "D215": ("under an enlarged panel a running session's ⌘. sends nothing and a fork preview takes neither Esc nor a click in the panel, both working again once restored", desktop_enlarge_covered),
    "D213": ("an attachment's page drags at 1440 like the file panel and enlarges over the whole window keeping its source view", desktop_attachment),
    "D214": ("at 440, 350 and 320 the file and attachment bars with the Mac's Open split keep the name and every control, × included", desktop_bars),
}
