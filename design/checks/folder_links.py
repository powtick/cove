"""Folder links and full paths in plain text (design/files.md §2, §6), in the sample conversation that lists them."""

from playwright.async_api import expect as expect_ui
from file_session import EDITOR, PANEL, TREE, change, log, session, tree, writes
from harness import ST, still

ROOT = "/Users/mira/code/harbor.worktrees/feat-export-csv"
SHOTS = "/Users/mira/Downloads/shots"
BACK = "返回文件夹"


def paths(browser, base, **size):
    return session(browser, base, sid="s04", query="paths=s04", **size)


def link(p, path):
    return p.locator(f'main .md-link[data-file="{path}"]')


async def panel(p):
    return await p.evaluate("window.coveDebug.files().panels.s04")


async def rows(p):
    return await p.locator(f"{TREE} [data-path]").evaluate_all("rows => rows.map(r => r.dataset.path)")


async def title(p):
    return await p.locator(f"{PANEL} header").text_content()


async def drawn_links(browser, base):
    async with paths(browser, base) as p:
        reply = p.locator("main .md").last
        links = await reply.locator(".md-link").evaluate_all("e => e.map(x => [x.dataset.file, x.innerText, x.classList.contains('md-link-code')])")
        plain = [path for path, _, code in links if not code]
        assert [path for path, _, code in links if code] == ["~/Downloads/shots/", "src/export/", "docs/report.md", "~/Downloads/old-shots/", "~/.ssh/"], links
        assert plain == ["src/db", f"{SHOTS}/inbox.md", f"{SHOTS}/notes.md", f"{SHOTS}/dark/inbox.md", f"{SHOTS}/notes.md:2", f"{SHOTS}/dark/"], links
        assert all(path == words for path, words, _ in links if path != "src/db"), links
        # Body type and the link's color and line; the brackets and the comma around it are not part of it.
        styles = "e => { const s = getComputedStyle(e); return [s.fontFamily, s.fontSize, s.backgroundColor]; }"
        path = link(p, f"{SHOTS}/dark/")
        assert await path.evaluate(styles) == await reply.locator("p").first.evaluate(styles)
        assert await path.evaluate("e => getComputedStyle(e).textDecorationLine") == "underline"
        assert await path.evaluate("e => [e.previousSibling.data.at(-1), e.nextSibling.data[0]]") == ["（", "）"]
        await link(p, f"{SHOTS}/notes.md:2").click()
        await p.locator(f"{PANEL} {EDITOR}").wait_for()
        file = (await panel(p))["file"]
        assert (file["path"], file["at"]) == (f"{SHOTS}/notes.md", 2), file
        assert not await log(p, "fs/list") or [x["path"] for x in await log(p, "fs/list")] == [ROOT]
        await p.get_by_role("button", name=BACK).click()
        assert await title(p) == "feat-export-csv"


async def inside(browser, base):
    async with paths(browser, base, height=360) as p:
        await p.get_by_role("button", name="文件", exact=True).click()
        await p.get_by_role("button", name="仅显示有改动的文件").click()
        await link(p, "src/export/").click()
        row = tree(p, f"{ROOT}/src/export")
        await expect_ui(row).to_have_attribute("aria-expanded", "true")
        assert await title(p) == "feat-export-csv"
        assert await p.locator(TREE).get_attribute("aria-activedescendant") == await row.get_attribute("id")
        assert f"{ROOT}/src/export/csv.ts" in await rows(p)
        assert await p.get_by_role("button", name="仅显示有改动的文件").get_attribute("aria-pressed") == "false"
        await expect_ui(row).to_be_in_viewport(ratio=1)
        assert [x["path"] for x in await log(p, "fs/list")] == [ROOT, f"{ROOT}/src", f"{ROOT}/src/export"]
        # Asked for again after scrolling away, it comes back into view; the reader's own scrolling stays.
        await p.locator(TREE).evaluate("e => e.scrollTo(0, e.scrollHeight)")
        await still(p)
        far = await p.locator(TREE).evaluate("e => e.scrollTop")
        assert far > 0
        await link(p, "src/export/").click()
        await still(p)
        await expect_ui(row).to_be_in_viewport(ratio=1)
        assert (await panel(p))["reveal"] is None
        # A Markdown link without the separator: no file there, so the folder.
        await link(p, "src/db").click()
        await expect_ui(tree(p, f"{ROOT}/src/db")).to_have_attribute("aria-expanded", "true")
        assert not await log(p, "fs/read") and not await log(p, "fs/search")


async def outside(browser, base):
    async with paths(browser, base) as p:
        await link(p, "~/Downloads/shots/").click()
        await tree(p, f"{SHOTS}/notes.md").wait_for()
        assert await title(p) == "shots" and [x["path"] for x in await log(p, "fs/list")] == [SHOTS]
        assert await rows(p) == [f"{SHOTS}/dark", f"{SHOTS}/inbox.md", f"{SHOTS}/notes.md"]
        assert not await p.get_by_role("button", name="仅显示有改动的文件").count()
        # No way up: ← on the first level stays there, and nothing lists the parent.
        await p.locator(TREE).focus()
        for key in ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowLeft"]:
            await p.keyboard.press(key)
        assert await title(p) == "shots" and "/Users/mira/Downloads" not in [x["path"] for x in await log(p, "fs/list")]
        # ‹ from a file opened there is that tree again, closing and opening the panel keeps it, ‹ is the session's.
        await tree(p, f"{SHOTS}/notes.md").click()
        await p.locator(f"{PANEL} [data-file-view=markdown]").wait_for()
        await p.get_by_role("button", name=BACK).click()
        assert await title(p) == "shots"
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.locator(PANEL).wait_for(state="detached")
        await p.get_by_role("button", name="文件", exact=True).click()
        await tree(p, f"{SHOTS}/dark").wait_for()
        await p.get_by_role("button", name=BACK).click()
        await tree(p, f"{ROOT}/src").wait_for()
        assert await title(p) == "feat-export-csv"
        assert await p.get_by_role("button", name="仅显示有改动的文件").count() == 1
        watched = [x["path"] for x in await log(p, "fs/watch")]
        for path in [x["path"] for x in await log(p, "fs/unwatch")]:
            watched.remove(path)
        assert watched == [ROOT], watched
    # Over the details area ‹ goes back one level at a time: the folder, the session's tree, the conversation.
    async with paths(browser, base, width=600) as p:
        await link(p, "~/Downloads/shots/").click()
        await tree(p, f"{SHOTS}/dark").wait_for()
        assert await p.get_by_role("button", name="关闭").count() == 1
        await p.get_by_role("button", name=BACK).click()
        await tree(p, f"{ROOT}/src").wait_for()
        await p.get_by_role("button", name="返回", exact=True).click()
        assert not await p.locator(PANEL).count()


async def refused(browser, base):
    async with paths(browser, base) as p:
        for path, words in [("~/.ssh/", "无法打开文件夹：这个位置受保护"), ("~/Downloads/old-shots/", "无法打开文件夹：文件夹不存在")]:
            await link(p, path).click()
            await expect_ui(p.locator("main .md [role=alert]", has_text=words)).to_have_count(1)
            assert await link(p, path).evaluate("e => e.nextElementSibling?.getAttribute('role')") == "alert"
        assert not await p.locator(PANEL).count() and not await log(p)
        # An unsaved draft asks once; Cancel keeps it, Don't Save opens the folder and writes nothing.
        await link(p, "docs/report.md").click()
        await p.locator(f"{PANEL} [data-file-view=markdown]").wait_for()
        before = await panel(p)
        await link(p, "~/.ssh/").click()
        await still(p)
        assert await panel(p) == before
        await p.get_by_role("button", name="源码").click()
        await change(p, "draft")
        await link(p, "~/Downloads/shots/").click()
        await p.locator("[data-confirm]").wait_for()
        await p.keyboard.press("Escape")
        await p.locator("[data-confirm]").wait_for(state="detached")
        assert (await panel(p))["file"]["text"] == ["draft"] and (await panel(p))["folder"] is None
        await link(p, "~/Downloads/shots/").click()
        await p.get_by_role("button", name="不保存").click()
        await tree(p, f"{SHOTS}/dark").wait_for()
        await p.locator("[data-confirm]").wait_for(state="detached")
        assert not await writes(p)
        # Offline the link looks the same and does nothing.
        await p.evaluate(ST + ".setConnection('machine')")
        await link(p, "src/export/").dispatch_event("click")
        await still(p)
        assert (await panel(p))["folder"] == SHOTS


CASES = {
    "D225": ("in a reply, folders in inline code and full paths in plain text are links in the words' own type, the punctuation, commands, routes and web addresses around them aren't", drawn_links),
    "D226": ("a link to a folder in the session folder opens its tree down to it with the cursor on it and in view, with or without the final separator", inside),
    "D227": ("a link to a folder elsewhere shows that folder's own tree without a way up, ‹ going from its file to it and from it to the session's tree", outside),
    "D228": ("a protected or missing folder says so beside its link, and an unsaved draft is asked about once before a folder opens", refused),
}
