"""Check project reordering with a pointer."""

import json

from harness import ROOT, open_desktop, still

FAST = f"{json.loads((ROOT / 'design/tokens/tokens.json').read_text())['duration']['fast'] / 1000:g}s"


async def hold_group(pg, key="mbp/notes"):
    group = pg.locator(f"[data-row-key='g:{key}']")
    box = await group.bounding_box()
    x, y = box["x"] + 55, box["y"] + box["height"] - 14
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x, y - 4)
    assert not await pg.locator("[data-project-drag]").count()
    return x


async def drag_notes(pg):
    x = await hold_group(pg)
    first = pg.locator("[data-row-key^='g:']").first
    top = (await first.bounding_box())["y"]
    await pg.mouse.move(x, top + 6, steps=5)
    await pg.locator("[data-project-drag]").wait_for(timeout=2500)
    return x


MOVE_LOG = "window.coveDebug.log().filter(x=>x.action==='move_project')"


def row(pg, key):
    return pg.locator(f"[data-row-key='{key}']")


async def positions(rows):
    return [(await r.bounding_box())["y"] for r in rows]


# The label plus its padding, without the header's whitespace.
TITLE = """title => {
    const style = getComputedStyle(title);
    const line = Math.max(...Array.from(title.children, c => c.getBoundingClientRect().height));
    const label = title.firstElementChild;
    const font = getComputedStyle(label);
    return [line + parseFloat(style.paddingBottom), style.paddingLeft, style.paddingRight,
            font.fontSize, font.fontWeight, font.lineHeight, title.getBoundingClientRect().left];
}"""
LIFT = """el => {
    const style = getComputedStyle(el);
    const font = getComputedStyle(el.firstElementChild);
    const box = el.getBoundingClientRect();
    return [box.height, style.paddingLeft, style.paddingRight,
            font.fontSize, font.fontWeight, font.lineHeight, box.left];
}"""
PAINT = """el => {
    const style = getComputedStyle(el);
    const sample = document.createElement('span');
    el.append(sample);
    sample.style.backgroundColor = 'var(--color-sel)';
    sample.style.boxShadow = 'var(--shadow-xs)';
    const ref = getComputedStyle(sample);
    const result = [style.backgroundImage.includes(ref.backgroundColor), style.boxShadow !== 'none' && style.boxShadow === ref.boxShadow,
                    style.borderRadius === '0px', style.pointerEvents === 'none', el.inert];
    sample.remove();
    return result;
}"""


# Composite the real device label and the translucent row tint over the opaque list.
TAG_CONTRAST = r"""el => {
    const label = getComputedStyle(el.querySelector('.h-tag'));
    const row = getComputedStyle(el);
    const rgba = value => value.match(/rgba?\(([^)]+)\)/)[1].split(',').map(Number);
    const over = ([r,g,b,a=1], base) => [r,g,b].map((v,i) => Math.round(v*a + base[i]*(1-a)));
    const bg = over(rgba(label.backgroundColor), over(rgba(row.backgroundImage), rgba(row.backgroundColor)));
    const luminance = rgb => rgb.map(x => x/255).map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4)
        .reduce((s,v,i) => s + v * [0.2126,0.7152,0.0722][i], 0);
    const [lo, hi] = [luminance(bg), luminance(over(rgba(label.color), bg))].sort((x,y) => x-y);
    return (hi+0.05)/(lo+0.05);
}"""


async def check_device(pg):
    ratio = await pg.locator("[data-project-drag]").evaluate(TAG_CONTRAST)
    assert ratio >= 4.5, ratio


async def reorder(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    pg.set_default_timeout(3500)
    await still(pg)
    groups = pg.locator("[data-row-key^='g:']")
    source = row(pg, "g:mbp/notes")
    other = row(pg, "g:mini/harbor")
    neighbors = [row(pg, k) for k in ("g:mbp/lantern", "b:mbp/lantern/feat/plugin-api", "s:s07", "g:mbp/harbor")]
    original = await positions(neighbors)
    start = await source.bounding_box()
    foreign = await other.bounding_box()
    title = await source.evaluate(TITLE)
    lifted = pg.locator("[data-project-drag]")
    await pg.evaluate("""() => {
        window.slides = [];
        document.addEventListener('transitionrun', e => {
            if (e.propertyName !== 'transform' || !e.target.closest('#session-tree')) return;
            const kind = e.target.matches('[data-project-drag]') ? 'title' : 'row';
            window.slides.push([kind, getComputedStyle(e.target).transitionDuration]);
            if (kind === "row" && e.target.firstElementChild?.dataset.rowKey)
                window.slides.push([e.target.firstElementChild.dataset.rowKey, getComputedStyle(e.target).transitionDuration]);
        });
    }""")

    async def released(expected):
        await pg.mouse.up()
        await lifted.wait_for(state="detached")
        await still(pg)
        assert await source.is_visible() and (await source.bounding_box())["y"] == expected
        assert not await pg.locator("[data-project-source]").count()
        if expected == start["y"]:
            assert await positions(neighbors) == original
            assert await pg.evaluate(MOVE_LOG) == []

    x = await drag_notes(pg)
    await still(pg)
    current = await lifted.evaluate(LIFT)
    assert current == title, (current, title)
    paint = await lifted.evaluate(PAINT)
    assert all(paint), paint
    assert not await source.is_visible() and not await pg.locator("[data-project-drop]").count()
    shifted = [y + start["height"] for y in original]
    assert await positions(neighbors) == shifted
    assert await other.bounding_box() == foreign and await pg.evaluate(MOVE_LOG) == []
    assert ["row", FAST] in await pg.evaluate("window.slides")
    slides = await pg.evaluate("window.slides")
    for key in ("g:mbp/lantern", "b:mbp/lantern/feat/plugin-api", "s:s07", "g:mbp/harbor"):
        assert [key, FAST] in slides, (key, slides)
    # Moving inside the opened slot must not dislodge it. Only the vertical component follows.
    await pg.mouse.move(x + 45, original[0] + start["height"] - 8)
    await still(pg)
    assert await positions(neighbors) == shifted
    before = await lifted.bounding_box()
    await pg.mouse.move(x, original[0] + start["height"] - 14)
    after = await lifted.bounding_box()
    assert before["x"] == after["x"] == title[-1] and before["y"] - after["y"] == 6
    await pg.mouse.move(x + 45, start["y"] + start["height"] - 8)
    assert (await lifted.bounding_box())["x"] == title[-1]
    await released(start["y"])

    x = await hold_group(pg)
    await pg.mouse.move(x, foreign["y"] + foreign["height"] - 8)
    assert await lifted.count() == 1 and await positions(neighbors) == original
    await released(start["y"])
    await drag_notes(pg)
    await still(pg)
    await pg.evaluate("window.slides = []")
    await pg.keyboard.press("Escape")
    await released(start["y"])
    assert ["title", FAST] in await pg.evaluate("window.slides")
    await drag_notes(pg)
    await pg.mouse.move(500, 230)
    await released(start["y"])

    await pg.evaluate("window.slides = []")
    await drag_notes(pg)
    await still(pg)
    assert await pg.evaluate(MOVE_LOG) == []
    await released(original[0])
    assert ["title", FAST] in await pg.evaluate("window.slides")
    assert await positions(neighbors) == shifted
    assert await pg.evaluate(MOVE_LOG) == [{"action": "move_project", "machine": "mbp", "workspace": "notes", "before": "lantern"}]
    assert await groups.evaluate_all("rs=>rs.map(e=>e.dataset.rowKey)") == [
        "g:mbp/notes", "g:mbp/lantern", "g:mbp/harbor", "g:mini/harbor"
    ]
    await groups.first.hover()
    await groups.first.get_by_role("button", name="新会话").click()
    await still(pg)
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    assert await pg.get_by_role("menuitem").all_text_contents() == ["notes", "lantern", "harbor", "导入项目…"]
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_edges(browser, base):
    pg = await open_desktop(browser, base, height=480)
    pg.set_default_timeout(3500)
    await still(pg)
    selector = "#session-tree"
    scroll = pg.locator(selector)
    await scroll.evaluate("el => el.scrollTop = 0")
    await still(pg)
    assert await scroll.evaluate("el => el.scrollHeight > el.clientHeight && el.scrollTop === 0")
    box = await scroll.bounding_box()
    first = pg.locator("[data-row-key='g:mbp/lantern']")
    top = (await first.bounding_box())["y"]
    x = await hold_group(pg, "mbp/harbor")
    # One pointer event at each edge. All subsequent scrolling must come from the gesture.
    await pg.mouse.move(x, box["y"] + box["height"] - 4)
    await pg.wait_for_function("""s => {
        const el = document.querySelector(s);
        return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    }""", arg=selector)
    lifted = await pg.locator("[data-project-drag]").bounding_box()
    assert box["y"] + box["height"] - lifted["y"] - lifted["height"] >= 8, lifted
    await pg.mouse.move(x, box["y"] + 4)
    await pg.wait_for_function("s => document.querySelector(s).scrollTop === 0", arg=selector)
    lifted = await pg.locator("[data-project-drag]").bounding_box()
    assert lifted["y"] - box["y"] >= 8, lifted
    await pg.mouse.move(x, top + 6)
    await still(pg)
    assert (await first.bounding_box())["y"] > top
    await check_device(pg)
    assert not await pg.locator("[data-project-drop]").count()
    assert await pg.evaluate(MOVE_LOG) == []
    await pg.mouse.up()
    await still(pg)
    assert (await row(pg, "g:mbp/harbor").bounding_box())["y"] == top
    assert await pg.evaluate(MOVE_LOG) == [
        {"action": "move_project", "machine": "mbp", "workspace": "harbor", "before": "lantern"}
    ]
    assert not pg.errors, pg.errors
    await pg.close()


async def reduced(browser, base):
    pg = await open_desktop(browser, base, "theme=light&data=empty")
    pg.set_default_timeout(3500)
    await pg.emulate_media(reduced_motion="reduce")
    await still(pg)
    first = row(pg, "g:mini/harbor")
    second = row(pg, "g:mini/harbor-copy")
    top, bottom = await positions([first, second])
    await pg.evaluate("""() => {
        window.slides = [];
        document.addEventListener('transitionrun', e => {
            if (e.propertyName === 'transform' && e.target.closest('#session-tree')) window.slides.push(e.propertyName);
        });
    }""")
    title = await second.evaluate(TITLE)
    x = await hold_group(pg, "mini/harbor-copy")
    await pg.mouse.move(x, top + 6)
    assert await pg.locator("[data-project-drag]").evaluate(LIFT) == title
    await check_device(pg)
    assert (await first.bounding_box())["y"] == bottom
    assert await pg.evaluate(MOVE_LOG) == []
    await pg.mouse.up()
    assert not await pg.locator("[data-project-drag]").count()
    await still(pg)
    assert await pg.evaluate("window.slides") == []
    assert await positions([first, second]) == [bottom, top]
    assert await pg.evaluate(MOVE_LOG) == [
        {"action": "move_project", "machine": "mini", "workspace": "harbor-copy", "before": "harbor"}
    ]
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_order(browser, base):
    await reorder(browser, base)
    await reduced(browser, base)
