"""Desktop right panel width (files.md §1): the file panel's and an attachment's left line dragged at ordinary Mac
window widths, and the width remembered."""

from file_session import PANEL, TREE, open_tree, session
from harness import ST, still

CONV = "[data-scroll=conversation]"
WIDTH_KEY = "cove.desktop.panelWidth"
HTML = "/site/report.html"
FRAME = f"{PANEL} [data-file-view=html] iframe"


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


CASES = {
    "D210": ("at 1440 the file panel's visible line drags 90 wider and 180 narrower, stops at 320 and where the conversation keeps 400 (cursor pointing back) and moves back at once; keys, double-click, over an HTML frame, a wider sidebar and 1470", desktop_drag),
    "D211": ("a width dragged in a wide window is shown as far as it fits and kept when a drag presses against that limit, double-click resets it, and a panel closed mid-drag leaves its frame clickable", desktop_memory),
}
