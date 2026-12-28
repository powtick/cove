"""Desktop file panel and file picker (flows §20)."""

import file_saving
from playwright.async_api import expect as expect_ui
from file_session import CHANGES, D_FILE, EDITOR, FILE, PANEL, ROOT, SRC, TREE, change, desktop_moved_mention, editor, log, open_tree, session, tree, writes
from harness import ST, open_desktop, settled, still


async def folder_title(p, name):
    header = p.locator(f"{PANEL} header")
    assert await header.text_content() == name
    assert await header.locator(".lucide-folder").count() == 1
    assert not await header.locator("[aria-haspopup],.lucide-chevron-down,button:has(.lucide-folder)").count()


async def desktop_link(browser, base):
    async with session(browser, base, sid="s06", query="flow=s06") as p:
        chip = p.locator("main .md-link").first
        assert await chip.locator("svg").count() == 0
        await chip.click()
        content = await p.locator(f"{PANEL} {EDITOR}").inner_text()
        file = await p.evaluate("window.coveDebug.files().panels.s06.file")
        assert await chip.inner_text() == "help.ts"
        assert await chip.get_attribute("title") == file["path"] + "#L3"
        assert file["path"] == "/home/dev/lantern/src/cli/help.ts" and file.get("at") == 3
        assert "export const HELP" in content and "Run the project" in content, content
        ops = await p.evaluate("window.coveDebug.log().filter(x=>x.action.startsWith('fs/'))")
        assert [op["path"] for op in ops if op["action"] == "fs/read"] == [file["path"]]
        assert not any(op["action"] == "fs/download" for op in ops)
        await p.get_by_role("button", name="返回文件夹").click()
        await p.locator(TREE).wait_for()
        await folder_title(p, "lantern")
        root = "/Users/mira/code/lantern"
        paths = await p.locator(f"{TREE} [data-path]").evaluate_all("rows => rows.map(r=>r.dataset.path)")
        assert paths and all(path.startswith(root + "/") for path in paths), paths
        ops = await p.evaluate("window.coveDebug.log().filter(x=>x.action.startsWith('fs/'))")
        assert [op["path"] for op in ops if op["action"] == "fs/list"] == [root]
        assert [op["path"] for op in ops if op["action"] == "fs/watch"] == [root, file["path"]]
        assert [op["path"] for op in ops if op["action"] == "fs/unwatch"] == [file["path"]]


async def desktop_bare_name(browser, base):
    # A bare file name in inline code (`verify.ts` in s03's reply) stays plain code with no link.
    async with session(browser, base, sid="s03") as p:
        code = p.locator("main code.md-code", has_text="verify.ts")
        assert await code.count() == 1
        assert await p.locator("main a.md-link", has_text="verify.ts").count() == 0
        assert await p.locator('main [data-file="verify.ts"]').count() == 0
    # Inline code with a folder (`src/export/csv.ts` in s04's reply) opens directly without fs/search,
    # a path written from below src/ (`db/orders.ts`) falls back once to fs/search and opens `src/db/orders.ts`,
    # while a missing file (`docs/export.md`) shows the not-found sentence rather than the generic one.
    async with session(browser, base, sid="s04") as p:
        link = p.locator('main a.md-link[data-file="src/export/csv.ts"]')
        assert await link.count() == 1
        await link.click()
        await p.locator(f"{PANEL} {EDITOR}").wait_for()
        file = await p.evaluate("window.coveDebug.files().panels.s04.file")
        assert file["path"].endswith("/src/export/csv.ts"), file["path"]
        assert await log(p, "fs/search") == []
        nested = p.locator('main a.md-link[data-file="db/orders.ts"]')
        assert await nested.count() == 1
        await nested.click()
        await expect_ui(p.locator(f"{PANEL} [data-file-name]")).to_have_text("orders.ts")
        file = await p.evaluate("window.coveDebug.files().panels.s04.file")
        assert file["path"].endswith("/src/db/orders.ts"), file["path"]
        assert [x["query"] for x in await log(p, "fs/search")] == ["db/orders.ts"]
        missing = p.locator('main a.md-link[data-file="docs/export.md"]')
        assert await missing.count() == 1
        await missing.click()
        alert = p.locator("main [role=alert]").last
        await alert.wait_for()
        got = (await alert.inner_text()).strip()
        assert got == "无法打开文件：文件不存在", repr(got)


async def desktop_tree(browser, base):
    async with session(browser, base) as p:
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.locator(TREE).wait_for()
        opened = await log(p)
        assert [x["action"] for x in opened] == ["fs/list", "fs/git_status", "fs/watch"], opened
        assert opened[0]["path"] == opened[2]["path"] == ROOT
        assert await p.get_by_role("button", name="文件", exact=True).locator(".lucide-folder").count() == 1
        await folder_title(p, "fix-retry-backoff")
        await p.locator(TREE).focus()
        for key in ["ArrowDown"] * 4 + ["ArrowRight", "Escape"]:
            await p.keyboard.press(key)
        assert [x["path"] for x in await log(p, "fs/list")] == [ROOT, SRC]
        assert await tree(p, FILE).get_attribute("data-git") == "M"
        await p.keyboard.press("ArrowLeft")
        assert [x["path"] for x in await log(p, "fs/unwatch")] == [SRC]
        active = await p.locator(TREE).get_attribute("aria-activedescendant")
        assert active and active == await tree(p, SRC).get_attribute("id")
        await p.keyboard.press("ArrowLeft")
        assert await p.locator(TREE).get_attribute("aria-activedescendant") == active
        assert [x["path"] for x in await log(p, "fs/list")] == [ROOT, SRC]
        toggle = p.get_by_role("button", name="仅显示有改动的文件")
        await toggle.click()
        assert await p.locator(f"{TREE} [data-git]").evaluate_all("rows => rows.map(r=>r.dataset.path)") == [f"{ROOT}/{x}" for x in CHANGES]
        await toggle.click()
        assert await tree(p, FILE).count() == 0
        assert not await p.locator('[data-path$="/.git"]').count() and not await writes(p)


async def desktop_plan(browser, base):
    async with session(browser, base, sid="s07", width=1640) as p:
        assert await p.evaluate(ST + ".readers.s07.kind") == "plan"
        await open_tree(p)
        edge = p.locator(f"{PANEL} [role=separator]")
        before = (await p.locator(PANEL).bounding_box())["width"]
        box = await edge.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + 60
        await p.mouse.move(x, y)
        await p.mouse.down()
        await p.mouse.move(x - 50, y, steps=4)
        await p.mouse.up()
        await settled(p)
        width = (await p.locator(PANEL).bounding_box())["width"]
        assert width == before + 50 and box["width"] == 16, (width, before, box)
        await p.get_by_role("button", name="阅读全文").first.click()
        await still(p)
        assert not await p.locator(PANEL).count() and await p.evaluate(ST + ".readers.s07.kind") == "plan"
        assert (await p.locator("section:has(article)").last.bounding_box())["width"] == width
        await open_tree(p)
        assert await p.evaluate(ST + ".readers.s07") is None and not await p.locator("section article").count()
        # The dragged width holds at ordinary Mac widths (the conversation keeps `content-drag-min`); below docking it is the page.
        for frame, expected in [(1470, width), (1440, width), (1439, 1123), (1640, width)]:
            await p.set_viewport_size({"width": frame, "height": 800})
            await still(p)
            actual = (await p.locator(PANEL).bounding_box())["width"]
            assert actual == expected, (frame, actual, expected)


async def desktop_narrow(browser, base):
    async with session(browser, base, sid="s07", width=1439) as p:
        assert await p.evaluate(ST + ".readers.s07") is None
        await p.get_by_role("button", name="阅读全文").first.click()
        await still(p)
        assert not await p.locator("[data-scroll=conversation],main .title-bar").count()
        assert await p.get_by_role("button", name="批准并自动改").count()
        await p.set_viewport_size({"width": 1440, "height": 800})
        await still(p)
        assert (await p.locator("section:has(article)").last.bounding_box())["width"] == 440
    async with session(browser, base, width=600) as p:
        await open_tree(p)
        await still(p)
        assert await p.locator(PANEL).bounding_box() == await p.locator("main").bounding_box()
        assert not await p.locator("[data-scroll=conversation],main .title-bar").count()
        await p.get_by_role("button", name="返回", exact=True).click()
        assert not await p.locator(PANEL).count() and len(await log(p, "fs/unwatch")) == 1


async def desktop_hidden(browser, base):
    async with session(browser, base, width=600) as p:
        await editor(p)
        await change(p)
        await p.evaluate(ST + ".showList()")
        await p.locator(PANEL).wait_for(state="detached")
        await p.keyboard.press("Meta+KeyS")
        saved = await writes(p)
        draft = await p.evaluate(D_FILE)
    async with session(browser, base) as p:
        await p.evaluate(ST + ".setModule('tasks')")
        await settled(p)
        await p.keyboard.press("Meta+Alt+KeyB")
        opened = await p.evaluate("window.coveDebug.files().panels.s01?.open ?? false")
        assert not saved and not opened and not await log(p), (saved, opened)
        assert draft["text"] == ["local"] and draft["saved"] != draft["text"]


async def desktop_offline(browser, base):
    async with session(browser, base, width=600) as p:
        await editor(p)
        await p.evaluate(ST + ".setConnection('machine')")
        await p.locator(f"{PANEL} .opacity-unsent").wait_for()
        assert await p.locator(EDITOR).get_attribute("contenteditable") == "false"
        await p.get_by_role("button", name="返回文件夹").click()
        assert await p.locator(TREE).evaluate("e => !!e.closest('[inert]')")
        await p.get_by_role("button", name="返回", exact=True).click()
        assert not await p.locator(PANEL).count() and not await writes(p)


async def desktop_watches(browser, base):
    async with session(browser, base) as p:
        await editor(p)
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.locator(PANEL).wait_for(state="detached")
        assert sorted(x["path"] for x in await log(p, "fs/unwatch")) == [ROOT, SRC, FILE]
        await p.evaluate(f"window.coveDebug.changeOnDisk('mini','{FILE}',['changed while closed'])")
        assert len(await log(p, "fs/read")) == 1
        await p.get_by_role("button", name="文件", exact=True).click()
        assert "changed while closed" in await p.locator(EDITOR).inner_text()
        assert sorted(x["path"] for x in await log(p, "fs/watch")) == sorted([ROOT, SRC, FILE] * 2)
        listed = [x["path"] for x in await log(p, "fs/list")]
        diffs = [x["path"] for x in await log(p, "fs/git_diff")]
        assert listed == [ROOT, SRC] * 2 and diffs == [FILE] * 2, (listed, diffs)
        await p.get_by_role("button", name="返回文件夹").click()
        await tree(p, SRC + "/db").click()
        await tree(p, SRC).click()
        assert sorted(x["path"] for x in (await log(p, "fs/unwatch"))[3:]) == [SRC, SRC + "/db", FILE]
        assert not await writes(p)


async def mentions(p, box):
    await box.press_sequentially("see @ret")
    assert [x["query"] for x in await log(p, "fs/search")] == ["", "r", "re", "ret"]
    hit = p.get_by_role("option", name="src/retry.ts", exact=True)
    await hit.wait_for()
    await box.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    assert await box.input_value() == "see @ret"
    await box.press("Enter")
    assert await box.input_value() == "see @src/retry.ts "
    assert not await p.locator("[role=listbox]").count()
    await box.fill("mail a@ret")
    assert len(await log(p, "fs/search")) == 4
    await box.fill("@src")
    await box.press("Tab")
    await expect_ui(box).to_have_value("@src/")
    assert [x["query"] for x in await log(p, "fs/search")][-2:] == ["src", "src/"]
    await box.press("Escape")
    assert await box.input_value() == "@src/" and not await p.locator("[role=listbox]").count()
    await box.fill("@")
    for direction, index in [("ArrowUp", -1), ("ArrowDown", 0)]:
        await box.press(direction)
        await settled(p)
        assert await p.locator("[role=listbox]").evaluate(
            """(list, index) => {
            const choice = [...list.querySelectorAll('[role=option]')].at(index);
            const bounds = list.getBoundingClientRect(), row = choice.getBoundingClientRect();
            return choice.ariaSelected === "true" && row.top >= bounds.top && row.bottom <= bounds.bottom;
        }""",
            index,
        )
    await box.press("Escape")
    assert await box.input_value() == "@" and len(await log(p, "fs/search")) == 7
    assert not await p.evaluate("window.coveDebug.log().some(x=>['send','queue','answer'].includes(x.action))")


async def desktop_mention(browser, base):
    async with session(browser, base) as p:
        box = p.locator(".bottom-area textarea").last
        await mentions(p, box)
        await box.fill("see @ret later")
        await box.evaluate("e => e.setSelectionRange(8, 8)")
        await box.press("Backspace")
        await p.get_by_role("option", name="src/retry.ts", exact=True).click()
        assert await box.input_value() == "see @src/retry.ts  later"
        assert not await log(p, "fs/download")


async def drag_sidebar(p, delta):
    edge = p.locator(".sidebar-panel [role=separator]")
    box = await edge.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + 80
    await p.mouse.move(x, y)
    await p.mouse.down()
    await p.mouse.move(x + delta, y, steps=4)
    await p.mouse.up()
    await still(p)


async def desktop_sidebar_widen(browser, base):
    async with session(browser, base, sid="s01", width=1440) as p:
        await open_tree(p)
        await still(p)
        assert (await p.locator(".sidebar-panel").bounding_box())["width"] == 264
        assert (await p.locator(PANEL).bounding_box())["width"] == 440
        assert (await p.locator("[data-scroll=conversation]").bounding_box())["width"] == 684
        await drag_sidebar(p, 120)
        sidebar_w = (await p.locator(".sidebar-panel").bounding_box())["width"]
        main_w = (await p.locator("main").bounding_box())["width"]
        panel_w = (await p.locator(PANEL).bounding_box())["width"]
        conv = p.locator("[data-scroll=conversation]")
        assert sidebar_w == 360 and main_w == 1028, (sidebar_w, main_w)
        assert panel_w == 440 and panel_w < main_w, (panel_w, main_w)
        assert await conv.count() == 1 and (await conv.bounding_box())["width"] == 588
        assert await p.locator("main .title-bar").count() == 1
        # A plan waiting for approval also docks beside the 588px conversation at 1440/360.
        await p.evaluate(ST + ".openSession('s07')")
        await still(p)
        assert await p.evaluate(ST + ".readers.s07.kind") == "plan"
        assert (await p.locator("section:has(article)").last.bounding_box())["width"] == 440
        assert (await conv.bounding_box())["width"] == 588
        assert await p.locator("main .title-bar").count() == 1
        # Returning to s01: a genuinely narrower window (1439) still takes the full page at 360 and default 264.
        await p.evaluate(ST + ".openSession('s01')")
        await still(p)
        await p.set_viewport_size({"width": 1439, "height": 800})
        await still(p)
        assert (await p.locator(PANEL).bounding_box())["width"] == (await p.locator("main").bounding_box())["width"] == 1027
        assert not await p.locator("[data-scroll=conversation],main .title-bar").count()
        await p.locator(".sidebar-panel [role=separator]").dblclick()
        await still(p)
        assert (await p.locator(".sidebar-panel").bounding_box())["width"] == 264
        assert (await p.locator(PANEL).bounding_box())["width"] == (await p.locator("main").bounding_box())["width"] == 1123
        assert not await p.locator("[data-scroll=conversation],main .title-bar").count()
        # Folding the sidebar at 1300 still leaves enough room to dock.
        await p.set_viewport_size({"width": 1300, "height": 800})
        await p.evaluate(ST + ".setSidebar('rail')")
        await still(p)
        assert (await p.locator(PANEL).bounding_box())["width"] == 440
        assert await conv.count() == 1 and (await conv.bounding_box())["width"] == 808
        assert await p.locator("main .title-bar").count() == 1
    # An Agent detail panel also stays docked at 1440 when the sidebar is widened to 360.
    ap = await open_desktop(browser, base, "background=claude&still=1", width=1440)
    try:
        ap.set_default_timeout(4000)
        await still(ap)
        await ap.locator('[data-agent-card="done"]').first.click()
        await still(ap)
        await drag_sidebar(ap, 120)
        assert (await ap.locator(".sidebar-panel").bounding_box())["width"] == 360
        assert (await ap.locator("[data-agent-panel]").bounding_box())["width"] == 440
        assert (await ap.locator("[data-scroll=conversation]").bounding_box())["width"] == 588
        assert await ap.locator("main .title-bar").count() == 1
        assert not ap.errors, ap.errors
    finally:
        await ap.close()


CASES = {
    "D108": ("clicking a reply goes straight to a file and line outside the repository, Back returns to the session repository, and outside folders aren't listed", desktop_link),
    "D139": ("the file panel's title is fixed to the session repository, expanding level by level, keyboard, changed-only and stopping the watch", desktop_tree),
    "D140": ("the diff toggles in place, ⌘S writes once against the read version, an external update re-reads", file_saving.desktop_editor),
    "D141": ("conflict overwrite uses the new version, Save a Copy uses an empty version", file_saving.desktop_conflict),
    "D142": ("switching sessions keeps edits, Back asks first, Esc cancels, not saving writes nothing", file_saving.desktop_leave),
    "D143": ("dragging the file panel wider, sharing the width with a plan and replacing each other", desktop_plan),
    "D144": ("in a narrow window the file panel fills the details area, Back closing only the panel", desktop_narrow),
    "D145": ("@ in the composer searches once per change, picking a folder searches on, picking a file only fills it in", desktop_mention),
    "D190": ("moving the cursor to another @ word of the same name folds the suggestions, and neither clicking nor Return fills in wrongly", desktop_moved_mention),
    "D191": ("widening the sidebar at 1440 keeps the file, plan and agent panels docked beside the conversation, while 1439 still takes the full page and 1300 folded still docks", desktop_sidebar_widen),
    "D146": ("in a narrow window offline the read-only content is kept, allowing Back to the tree and conversation", desktop_offline),
    "D147": ("closing or folding stops the watch; reopening lists the folder again, fetches the diff again and resumes the watch", desktop_watches),
    "D148": ("the narrow-window list page doesn't save background files, and the task module doesn't open the session file panel", desktop_hidden),
    "D149": ("leaving while offline offers only Cancel and Don't Save, shortcuts writing nothing", file_saving.offline),
    "D150": ("over the byte limit the error shows only under the file header, and saving works once corrected", file_saving.oversize),
    "D151": ("leaving with an unresolved conflict offers no save, Cancel keeping the three ways to handle it", file_saving.conflicted_leave),
    "D216": ("a bare file name in a reply renders as plain code with no link, a folder path opens directly, a nested folder path resolves once by suffix, and a missing link says it does not exist", desktop_bare_name),
}
