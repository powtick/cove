"""The domain filter above the gear (modules §1 “Domain filter”), a domain's logo, and the limit on its name (modules §4)."""

import struct
import zlib

from harness import PAIR_LINK, ST, open_desktop, still

BUTTON = "nav[aria-label='模块'] button[aria-haspopup=menu]"
MARKS = f"[...document.querySelectorAll(\"{BUTTON} [data-domain-mark]\")].map((e) => [e.dataset.domainMark, Math.round(e.getBoundingClientRect().width)])"
KEYS = "[...document.querySelectorAll('#session-tree [data-row-key]')].map((e) => e.dataset.rowKey)"
DOTS = "[...document.querySelectorAll('.rail-item')].map((b) => b.querySelector('.rail-dot')?.dataset.attention ?? null)"
MENU = """[...document.querySelectorAll('[role=menu] [role^=menuitem]')].map((e) => [e.textContent.trim().replace(/^.*(?=工坊|实验室)/, ''), !!e.querySelector('.lucide-check'),
  Math.round(e.querySelector('[data-domain-mark]')?.getBoundingClientRect().width ?? 0)])"""
FRAMES = "[...document.querySelectorAll('[data-domain-frame]')].map((e) => e.dataset.domainFrame)"
STORE = "cove.desktop.domain-filter"
# Tall enough for every row of the sample to be drawn (the list is virtual).
TALL = 1500


def png(width, height):
    """An orange picture of this size."""

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    lines = (b"\0" + b"\xe8\x62\x2c" * width) * height
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(lines)) + chunk(b"IEND", b"")


async def ready(pg, base):
    await pg.goto(f"{base}?panel=0")
    await pg.wait_for_function("() => !!window.coveDebug && document.querySelector('#root > *')")
    await pg.evaluate("document.fonts.ready")
    await still(pg)


async def choose(pg, name):
    await pg.locator(BUTTON).click()
    await still(pg)
    await pg.get_by_role("menuitem", name=name).click()
    await still(pg)


async def sessions(browser, base):
    # Two windows of one app share their storage, so both are opened in one context.
    context = await browser.new_context(viewport={"width": 1280, "height": TALL})
    pg = await context.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    await ready(pg, base)
    try:
        button = pg.locator(BUTTON)
        gear = await pg.get_by_role("navigation", name="模块").get_by_role("button", name="设置").bounding_box()
        box = await button.bounding_box()
        assert (box["width"], box["height"], box["x"]) == (36, 36, gear["x"]) and box["y"] + 36 == gear["y"], (box, gear)
        assert await button.get_attribute("aria-label") == "域，所有域"
        assert await pg.evaluate(MARKS) == [["studio", 18], ["lab", 18]], "both logos, overlapping"
        dots = await pg.evaluate(DOTS)
        await button.click()
        await still(pg)
        assert await pg.evaluate(MENU) == [["所有域", True, 0], ["工坊", False, 18], ["实验室", False, 18]]
        await pg.keyboard.press("Escape")

        # A device folded in the full list is folded in its domain's too.
        await pg.evaluate(f"{ST}.setExpanded('n:build-01', false)")
        await still(pg)
        folded = await pg.evaluate(KEYS)
        opened = await pg.evaluate(f"{ST}.detail")
        await choose(pg, "实验室")
        shown = await pg.evaluate(KEYS)
        assert shown and shown == folded[folded.index("n:studio") :], (shown, folded)
        assert await pg.locator("#session-tree [data-domain-mark]").count() == 0, "one domain: its devices need no logo"
        assert await pg.evaluate(MARKS) == [["lab", 22]]
        assert await button.get_attribute("aria-label") == "域，实验室"
        assert await pg.evaluate(DOTS) == dots, "the rail's dots still count every domain"
        assert await pg.evaluate(f"{ST}.detail") == opened, "the session on screen stays"

        # New Session goes to the filtered domain; a notification opens its session and leaves the filter alone.
        await pg.evaluate(f"{ST}.newSession(null)")
        await still(pg)
        assert await pg.evaluate(f"{ST}.domain") == "lab"
        assert (await pg.locator("main [data-target-row] button").first.inner_text()).strip() == "Mac Studio"
        await pg.evaluate("window.coveDebug.notify('s07')")
        await pg.locator(".w-notice").click()
        await still(pg)
        assert await pg.evaluate(f"[{ST}.detail.id, {ST}.scope]") == ["s07", "lab"]
        assert await pg.evaluate(KEYS) == shown

        # Searching: the shown domain's hits, then how many another domain has.
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('harbor')")
        await still(pg)
        elsewhere = await pg.locator("[data-hits-elsewhere]").all_inner_texts()
        assert len(elsewhere) == 1 and elsewhere[0].startswith("工坊还有 "), elsewhere
        assert "没有「harbor」" in await pg.locator("#session-tree").inner_text()
        await pg.evaluate(f"{ST}.setSearchOpen(false)")

        # Another window follows, and the choice is there after a restart.
        other = await context.new_page()
        await ready(other, base)
        assert await other.evaluate(f"{ST}.scope") == "lab"
        await other.evaluate(f"{ST}.setScope(null)")
        await pg.wait_for_function(f"{ST}.scope === null")
        await other.close()
        await still(pg)
        assert await pg.evaluate(KEYS) == folded, "every domain again: the folds are as they were"
        assert await pg.evaluate(f"localStorage.getItem('{STORE}')") is None
        assert not errors, errors
    finally:
        await context.close()


async def pages(browser, base):
    pg = await open_desktop(browser, base, "module=devices")
    try:
        assert await pg.evaluate(FRAMES) == ["studio", "lab"]
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'mini' }}, 'studio')")
        await still(pg)
        await choose(pg, "工坊")
        assert await pg.locator("[data-drawer=hub]").count() == 1, "the shown domain's drawer stays"
        await choose(pg, "实验室")
        assert await pg.evaluate(FRAMES) == ["lab"]
        assert await pg.locator("[data-drawer]").count() == 0, "a hidden domain's drawer closes"

        await pg.evaluate(f"{ST}.setModule('tasks')")
        await still(pg)
        listed = "[...document.querySelectorAll('[data-task-domain]')].map((e) => [e.dataset.taskDomain, e.querySelectorAll('[data-task-row]').length, !!e.querySelector('h2')])"
        assert await pg.evaluate(listed) == [["lab", 2, False]], "the filtered domain's automations, without its caption"
        await pg.get_by_role("button", name="新建自动化").click()
        await still(pg)
        assert await pg.evaluate(f"{ST}.newTask.domain") == "lab", "a new one goes to the filtered domain"
        # Its domain hidden, it gives its page away and is as it was when it is begun there again.
        await pg.get_by_role("textbox", name="名称").fill("半截")
        await choose(pg, "工坊")
        assert await pg.evaluate(f"{ST}.newTask") is None
        await choose(pg, "实验室")
        await pg.get_by_role("button", name="新建自动化").click()
        await still(pg)
        assert await pg.get_by_role("textbox", name="名称").input_value() == "半截"
        await pg.get_by_role("main").get_by_role("button", name="取消", exact=True).click()
        await still(pg)

        # An automation opened from elsewhere leaves the filter alone; filtering its domain away leads to the first one listed.
        await pg.evaluate(f"{ST}.openTask('t1', 'studio')")
        await still(pg)
        assert await pg.evaluate(f"[{ST}.scope, {ST}.task]") == ["lab", "t1"]
        await choose(pg, "工坊")
        assert await pg.evaluate(f"{ST}.task") == "t1", "the shown domain's page stays"
        await choose(pg, "实验室")
        assert await pg.evaluate(f"{ST}.task") is None
        assert await pg.evaluate(listed) == [["lab", 2, False]]
        await choose(pg, "所有域")
        assert await pg.evaluate(listed) == [["studio", 4, True], ["lab", 2, True]]
        await choose(pg, "实验室")

        # Leaving the filtered domain shows every domain again.
        await pg.evaluate(f"{ST}.setModule('devices'); {ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'studio' }}, 'lab')")
        await still(pg)
        await pg.get_by_role("button", name="退出实验室").click()
        await pg.get_by_role("alertdialog").get_by_role("button", name="退出", exact=True).click()
        await still(pg)
        assert await pg.evaluate(f"[{ST}.scope, {ST}.snap.domains.length]") == [None, 1]
        assert await pg.locator(BUTTON).count() == 0, "nothing to filter with one domain"
        await pg.evaluate(f"{ST}.setModule('sessions')")
        await still(pg)
        assert await pg.locator("#session-tree [data-domain-mark]").count() == 0, "one domain: no logos"
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()
    await joining(browser, base)


async def joining(browser, base):
    """A domain just joined is not hidden by the filter."""
    pg = await open_desktop(browser, base, "module=devices")
    try:
        await choose(pg, "实验室")
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'joinDomain' }})")
        field = pg.locator("[data-direct-connect] input")
        await field.fill(PAIR_LINK)
        await field.press("Enter")
        await pg.wait_for_function(f"{ST}.snap.domains.length === 3")
        await still(pg)
        assert await pg.evaluate(f"{ST}.scope") is None
        assert len(await pg.evaluate(FRAMES)) == 3
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def logo(browser, base):
    pg = await open_desktop(browser, base, "module=devices")
    try:
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'mini' }}, 'studio')")
        await still(pg)
        name_row = pg.locator("[data-name-row]")
        change = name_row.get_by_role("button", name="更换 logo")
        assert (await change.text_content()).strip() == "工"
        async with pg.expect_file_chooser() as chooser:
            await change.click()
        picture = {"name": "logo.png", "mimeType": "image/png", "buffer": png(300, 200)}
        await (await chooser.value).set_files(picture)
        await name_row.locator("[data-logo] image").wait_for()
        size = await name_row.locator("[data-logo] image").evaluate("(e) => { const i = new Image(); i.src = e.href.baseVal; return i.decode().then(() => [i.naturalWidth, i.naturalHeight, !!e.closest('[mask]')]); }")
        assert size == [256, 256, True], size
        await pg.locator(f"{BUTTON} [data-domain-mark=studio][data-logo]").wait_for()
        await change.click()
        await still(pg)
        assert await pg.get_by_role("menuitem").all_inner_texts() == ["选取图片", "移除 logo"]
        await pg.get_by_role("menuitem", name="移除 logo").click()
        await still(pg)
        assert await name_row.locator("[data-logo]").count() == 0
        sent = await pg.evaluate("window.coveDebug.log().filter((x) => x.action === 'domain/set_logo')")
        assert sent == [{"action": "domain/set_logo", "domain": "studio"}] * 2, sent
        # What is not a picture is refused here, and nothing is sent.
        await pg.set_input_files("[data-logo-picker]", {"name": "notes.png", "mimeType": "image/png", "buffer": b"notes"})
        await pg.get_by_text("无法读取这张图片").wait_for()
        assert await pg.evaluate("window.coveDebug.log().filter((x) => x.action === 'domain/set_logo').length") == 2

        # A name that is too long says so while it is typed, and neither Enter nor leaving the field saves it.
        await name_row.get_by_role("button", name="重命名").click()
        field = name_row.locator("input[aria-label='重命名']")
        await field.fill("公司开发测试环境")
        assert await pg.locator("[data-form-error]").count() == 0
        await field.fill("公司开发测试环境二")
        assert await pg.locator("[data-form-error]").inner_text() == "名称过长"
        await field.press("Enter")
        await field.evaluate("(e) => e.blur()")
        await still(pg)
        renames = "window.coveDebug.log().filter((x) => x.action === 'domain/rename')"
        assert await pg.evaluate(renames) == [] and await field.count() == 1
        await field.fill("My Company Cloud")
        await field.press("Enter")
        await still(pg)
        assert await pg.evaluate(renames) == [{"action": "domain/rename", "domain": "studio", "name": "My Company Cloud"}]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


CASES = {
    "D230": ("the domain filter lists one domain's sessions without its logo, directs New Session, survives a restart, and follows in other windows", sessions),
    "D231": ("the domain filter narrows devices and automations, takes a new automation, closes a hidden domain's drawer or automation, and ends when its domain is left or another is joined", pages),
    "D232": ("a domain's logo is cut to a square, shown round and removable, and a name wider than 16 is refused in place", logo),
}
