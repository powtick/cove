"""Desktop file page views (files.md §7): rendered views, source and language, and what a page or diagram may never do."""

from file_session import PANEL, TREE, session, writes

ROOT = "/Users/mira/code/harbor.worktrees/feat-export-csv"
BODY = f"{PANEL} [data-file-view], {PANEL} [data-language-bar]"
FILE = "window.coveDebug.files().panels.s04.file"


async def open_file(p, rel):
    assert await p.evaluate(f"window.coveDebug.openLink('s04', {ROOT + '/' + rel!r})")
    assert (await p.evaluate(FILE))["path"] == ROOT + "/" + rel
    await p.locator(BODY).first.wait_for()


async def shows(p, kind):
    """The page shows a rendered view of this kind, or (`source`) the text with its language strip."""
    await p.locator(f"{PANEL} [data-language-bar]" if kind == "source" else f"{PANEL} [data-file-view={kind}]").wait_for()


def watch_requests(p):
    """Every request the page makes to anywhere but the dev server."""
    seen = []
    p.on("request", lambda r: seen.append(r.url) if not r.url.startswith(("http://127.0.0.1", "http://localhost", "data:", "blob:", "about:")) else None)
    return seen


async def desktop_views(browser, base):
    async with session(browser, base, sid="s04") as p:
        await open_file(p, "docs/report.md")
        await shows(p, "markdown")
        body = p.locator(f"{PANEL} [data-file-view=markdown]")
        assert await body.locator("table").count() == 1
        # `../docs/backoff.png` and `/docs/backoff.png` are the session's docs/backoff.png; a path on the machine
        # outside the session folder is only its words (a link), never read as a picture.
        await body.locator("img[src^='data:image/png']").nth(1).wait_for()
        assert await body.locator("img[src^='data:image/png']").count() == 2
        assert await body.locator(".md-link", has_text="Elsewhere").count() == 1
        link = body.locator(".md-link", has_text="the order export")
        assert await link.locator("svg").count() == 0
        await link.click()
        await shows(p, "table")
        assert (await p.evaluate(FILE))["path"] == ROOT + "/data/orders.csv"
        rows = p.locator(f"{PANEL} .file-table tbody tr")
        assert await rows.count() == 4
        assert await rows.nth(1).locator("td").nth(4).inner_text() == "up 20%, best week"
        assert await rows.nth(3).locator("td").nth(4).text_content() == "line one\nline two"
        source = p.get_by_role("button", name="源码", exact=True)
        await source.click()
        assert await source.get_attribute("aria-pressed") == "true"
        assert "Search,412" in await p.locator(f"{PANEL} .cm-content").inner_text()
        await source.click()
        await shows(p, "table")

        await open_file(p, "scripts/serve")
        await shows(p, "source")
        assert await p.locator(f"{PANEL} [data-file-language]").inner_text() == "Python"
        assert await p.get_by_role("button", name="源码", exact=True).count() == 0

        await open_file(p, "package.json")
        await shows(p, "json")
        assert await p.locator(f"{PANEL} [data-file-view=json] [aria-expanded]").count() > 0


async def desktop_page(browser, base):
    async with session(browser, base, sid="s04") as p:
        seen = watch_requests(p)
        title = await p.title()
        await open_file(p, "site/report.html")
        frame = p.locator(f"{PANEL} [data-file-view=html] iframe")
        assert await frame.get_attribute("sandbox") == "" and await frame.get_attribute("allow") == ""
        page = await frame.get_attribute("srcdoc")
        assert "color: #1f62d0" in page, page
        # `../` and `/` (the session folder) read the session's picture; the machine's own path stays its alt text.
        assert page.count('src="data:image/png') == 2 and "<script" not in page, page
        assert "Elsewhere" in page and "fix-retry-backoff" not in page, page
        # A style sheet's own urls: `#grad` stays (the page's own gradient), `/docs/…` is the session's picture.
        assert "url(#grad)" in page and 'background: url("data:image/png' in page, page

        # One picture that fails to read, or a style sheet that does, is only that file missing; a picture named
        # many times is read once, and every copy put in counts toward the page's total.
        probe = await p.evaluate(
            """async () => {
              const { staticPage } = await import('/src/files/html.ts');
              const failing = await staticPage('<link rel="stylesheet" href="s.css"><img src="a.png" alt="A"><p>kept</p>', () => Promise.reject(new Error('not_found')));
              let reads = 0;
              const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil((7 * 1024 * 1024) / 3) * 4);
              const repeated = await staticPage('<img src="x.png" alt="X">'.repeat(62), async () => { reads += 1; return big; });
              const small = await staticPage('<img src="y.png">'.repeat(62), async () => 'data:image/png;base64,QUJD');
              return {
                failing: failing.html.includes('kept') && failing.html.includes('A') && !failing.html.includes('<img'),
                reads, placed: repeated.html.split(big).length - 1, skipped: repeated.skipped, trimmed: repeated.trimmed,
                small: small.html.split('QUJD').length - 1, smallSkipped: small.skipped,
              };
            }"""
        )
        assert probe == {"failing": True, "reads": 1, "placed": 3, "skipped": True, "trimmed": True, "small": 62, "smallSkipped": False}, probe

        await open_file(p, "site/widgets.html")
        assert await p.locator(f"{PANEL} [data-page-trimmed]").inner_text() == "预览不运行脚本，也不加载网络内容。"
        page = await p.locator(f"{PANEL} [data-file-view=html] iframe").get_attribute("srcdoc")
        assert "default-src 'none'" in page, page
        lower = page.lower()
        for gone in ["example.org", "<script", "onload", "onerror", "javascript:", "<iframe", "<object", "<base", "refresh", "prefetch", "@import", "srcset", "action=", " download", "<a href"]:
            assert gone not in lower, (gone, page)
        assert 'url("data:image/png' in page, page
        # Pictures that were left out leave their alt text, never a broken picture.
        assert "<img" not in lower and "<image" not in lower and "Missing" in page and "Remote set" in page, page
        await p.locator(f"{PANEL} [data-file-view=html] iframe").content_frame.get_by_text("Leave").click()
        assert await p.title() == title
        assert await p.locator(f"{PANEL} [data-file-view=html] iframe").get_attribute("srcdoc") == page
        assert not seen, seen


async def desktop_diagram(browser, base):
    async with session(browser, base, sid="s04") as p:
        seen = watch_requests(p)
        await open_file(p, "docs/flow.mmd")
        drawn = p.locator(f"{PANEL} [data-diagram=drawn]")
        await drawn.wait_for()
        frame = drawn.locator("iframe")
        assert await frame.get_attribute("sandbox") == "allow-scripts"
        assert "default-src 'none'" in await frame.get_attribute("srcdoc")
        assert (await frame.bounding_box())["height"] > 40

        await open_file(p, "docs/broken.mmd")
        failed = p.locator(f"{PANEL} [data-diagram=failed]")
        await failed.wait_for()
        assert await failed.get_by_role("alert").inner_text() == "无法绘制这张图。"
        await failed.get_by_role("button", name="显示源码").click()
        await shows(p, "source")
        assert "A --> ((B" in await p.locator(f"{PANEL} .cm-content").inner_text()

        await open_file(p, "docs/report.md")
        await p.locator(f"{PANEL} [data-file-view=markdown] [data-diagram=drawn]").wait_for()
        assert not seen, seen


async def desktop_open_actions(browser, base):
    async with session(browser, base, sid="s04") as p:
        await open_file(p, "dist/harbor-2.4.0.tgz")
        await shows(p, "none")
        page = p.locator(f"{PANEL} [data-file-view=none]")
        assert "harbor-2.4.0.tgz" in await page.inner_text()
        bar = p.locator(f"{PANEL} header [data-open-actions]")
        # Transparent with a hair outline, the same in both themes; no Open where no app can be asked (the samples).
        for actions in (bar, page.locator("[data-open-actions]")):
            assert await actions.locator("[data-open]").count() == 0
            look = actions.get_by_role("button", name="快速查看")
            assert await look.evaluate("b => getComputedStyle(b).backgroundColor") == "rgba(0, 0, 0, 0)"
            assert await look.evaluate("b => getComputedStyle(b).borderTopWidth") == "1px"
        assert await page.get_by_role("button", name="下载").count() == 0
        await bar.get_by_role("button", name="下载").click()
        ops = await p.evaluate("window.coveDebug.log().filter(x => x.action === 'fs/download').map(x => x.path)")
        assert ops == [ROOT + "/dist/harbor-2.4.0.tgz"], ops


async def desktop_attachments(browser, base):
    async with session(browser, base, sid="s08") as p:
        turn = p.locator("main [data-turn]").first
        bubble = await turn.locator(".rounded-bubble").first.bounding_box()
        picture = await turn.locator('[data-attachment="滚动卡顿.png"]').bounding_box()
        rows = turn.locator("[data-attachment-rows]")
        box = await rows.bounding_box()
        assert picture["y"] + picture["height"] <= bubble["y"] and bubble["y"] + bubble["height"] <= box["y"], (picture, bubble, box)
        assert await rows.locator("[data-attachment]").evaluate_all("rows => rows.map(r => [r.dataset.attachment, r.dataset.as])") == [["performance-trace.json", "file"]]
        assert "2.3 MB" in await rows.inner_text()
    async with session(browser, base, sid="s15") as p:
        row = p.locator('main [data-letter] [data-attachment="deploy.csv"]')
        await row.locator('button[title="deploy.csv"]').click()
        page = p.locator("[data-attachment-page]")
        await page.locator("[data-file-view=table]").wait_for()
        assert "附件" in await page.locator("header").inner_text()
        assert await page.locator(".file-table tbody tr").count() == 1
        await page.get_by_role("button", name="源码", exact=True).click()
        assert "service,status" in await page.locator(".cm-content").inner_text()
        await page.get_by_role("button", name="关闭").click()
        assert await p.locator("[data-attachment-page]").count() == 0


async def desktop_doc_links(browser, base):
    async with session(browser, base, sid="s04") as p:
        await open_file(p, "docs/report.md")
        await shows(p, "markdown")
        source = p.get_by_role("button", name="源码", exact=True)
        await source.click()
        await p.locator(f"{PANEL} .cm-content").click()
        await p.keyboard.type("draft ")
        await source.click()
        await shows(p, "markdown")
        link = p.locator(f"{PANEL} [data-file-view=markdown] .md-link", has_text="the order export")
        # A document's link leaves an unsaved draft only after asking; Esc stays, with the draft.
        await link.click()
        dialog = p.locator("[data-confirm]")
        await dialog.wait_for()
        await p.keyboard.press("Escape")
        await dialog.wait_for(state="detached")
        file = await p.evaluate(FILE)
        assert file["path"] == ROOT + "/docs/report.md" and "draft " in "\n".join(file["text"]), file["path"]
        await link.click()
        await p.get_by_role("button", name="不保存").click()
        await shows(p, "table")
        assert (await p.evaluate(FILE))["path"] == ROOT + "/data/orders.csv"
        assert not await writes(p)
        # Back is the folder, where the file was opened from.
        await p.get_by_role("button", name="返回文件夹").click()
        await p.locator(TREE).wait_for()


CASES = {
    "D200": ("the file page shows Markdown with its pictures and file links, a CSV table, a JSON tree and a script's language from its first line; Source toggles in place", desktop_views),
    "D201": ("an HTML file is a static page in a frame with no permissions: no script, handler, frame, base, refresh, form target, download or network address survives, and clicks inside lead nowhere", desktop_page),
    "D203": ("a file without a view shows its name, size and the open actions, outlined; Download in the bar stages it once; no Open where no app can be asked", desktop_open_actions),
    "D204": ("a message's pictures stay above its body and its files come after it as rows; a file's name opens its read-only page with the same views", desktop_attachments),
    "D205": ("a document's link asks before leaving an unsaved draft and keeps it on Esc; after it, Back returns to the folder", desktop_doc_links),
    "D202": ("a Mermaid file and fence draw in a frame that may run only its own script, reaching nothing; a broken one says so and offers its source", desktop_diagram),
}
