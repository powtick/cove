"""Desktop file page views (files.md §7): rendered views, source and language, and what a page or diagram may never do."""

import json

from file_session import PANEL, TREE, session, writes
from harness import ROOT as REPO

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


# What a page may do with a Storage: run on a real one and on the preview's stand-in, the answers are the same.
STORAGE_USE = """() => {
  const s = window.sessionStorage;
  s.setItem("size", 14);
  s.theme = "dark";
  s.gone = "x";
  s.setItem("getItem", null);
  const seen = [s.getItem("size"), s.size, s["theme"], s.getItem("none"), s.none === undefined, s.getItem("getItem"), typeof s.getItem,
    "theme" in s, "none" in s, delete s.gone, s.gone === undefined, s.length, s.key(s.length), s instanceof Storage, String(s)];
  s.removeItem("getItem");
  seen.push(Object.keys(s).sort(), Object.entries(s).sort(), JSON.parse(JSON.stringify(s)), [s.key(0), s.key(1)].sort());
  const names = [];
  for (const name in s) names.push(name);
  seen.push(names.sort());
  s.clear();
  seen.push(s.length, s.theme === undefined, Object.keys(s));
  return seen;
}"""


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
        # No external traffic. These stand in for a CDN and a cross-origin API.
        requests = []
        async def network(route):
            url = route.request.url
            requests.append(url)
            if url.endswith("/cdn.js"):
                await route.fulfill(content_type="text/javascript", body="window.cdn = 3;")
            elif url.endswith("/count"):
                await route.fulfill(headers={"Access-Control-Allow-Origin": "*"}, body="4")
            else:
                await route.abort()
        await p.route("https://example.org/**", network)
        title, location = await p.title(), p.url
        # The app's own values. The page below uses the same names.
        await p.evaluate("localStorage.setItem('draft', 'of the app'); document.cookie = 'draft=app'")
        await p.evaluate("""root => {
            const put = (name, text) => window.coveDebug.changeOnDisk("mini", root + "/site/" + name, [text]);
            put("counter.js", 'window.step = 2; window.marker = "</script>";');
            put("prototype.html", '<!doctype html><!--' + 'p'.repeat(1120000) + '-->' +
              '<button id="count" onclick="this.textContent = ++counterValue">Start</button>' +
              '<script src="counter.js"></script><script src="https://example.org/cdn.js"></script>' +
              // Everything an opaque origin refuses, before the page draws. A refused address keeps the state.
              '<script>window.found = [localStorage.getItem("draft"), sessionStorage.length, document.cookie];' +
              'localStorage.setItem("draft", "of the page"); localStorage.visits = 1 + Number(localStorage.visits || 0);' +
              'document.cookie = "draft=page"; history.replaceState({step: 1}, "", "https://example.org/orders");' +
              'history.pushState({step: 2}, "", "https://example.org/orders/2");</script>' +
              '<script>let counterValue = step + cdn; fetch("https://example.org/count").then(r => r.text()).then(n => {' +
              'counterValue += Number(n); document.getElementById("count").textContent = counterValue; });</script>');
        }""", ROOT)
        await open_file(p, "site/prototype.html")
        assert await p.evaluate(FILE + ".editable")
        frame = p.locator(f"{PANEL} [data-file-view=html] iframe")
        assert await frame.get_attribute("sandbox") == "allow-scripts" and await frame.get_attribute("allow") == ""
        doc = frame.content_frame
        await doc.get_by_role("button", name="9", exact=True).click()
        await doc.get_by_role("button", name="10", exact=True).wait_for()
        assert requests == ["https://example.org/cdn.js", "https://example.org/count"], requests
        isolation = await doc.locator("body").evaluate("""() => {
          const denied = f => { try { f(); return false } catch { return true } };
          return [window.origin, typeof window.cove, typeof window.coveDebug, typeof window.require,
            denied(() => parent.document), denied(() => parent.cove), denied(() => parent.localStorage),
            denied(() => { top.location.href = "https://example.org/away"; }),
            window.open("https://example.org/pop") === null, window.marker];
        }""")
        assert isolation == ["null", "undefined", "undefined", "undefined", True, True, True, True, True, "</script>"], isolation
        assert p.url == location and await p.title() == title

        # The page and the app don't see each other's values, and a page opened again starts empty.
        kept = "() => [window.found, localStorage.draft, localStorage.visits, document.cookie, history.state, location.pathname, document.scripts[0].src !== '']"
        fresh = [[None, 0, ""], "of the page", "1", "", {"step": 2}, "/file-preview.html", True]
        assert await doc.locator("body").evaluate(kept) == fresh, await doc.locator("body").evaluate(kept)
        assert await p.evaluate("[localStorage.draft, localStorage.visits === undefined, document.cookie]") == ["of the app", True, "draft=app"]
        real, stand_in = await p.evaluate(STORAGE_USE), await doc.locator("body").evaluate(STORAGE_USE)
        assert stand_in == real, (stand_in, real)
        source = p.get_by_role("button", name="源码", exact=True)
        await source.click()
        await shows(p, "source")
        assert await p.locator(f"{PANEL} .cm-content").get_attribute("contenteditable") == "true"
        await source.click()
        await doc.get_by_role("button", name="9", exact=True).wait_for()
        assert await doc.locator("body").evaluate(kept) == fresh, await doc.locator("body").evaluate(kept)

        await open_file(p, "site/report.html")
        await doc.get_by_text("Weekly report", exact=True).wait_for()
        page = await doc.locator("html").evaluate("e => e.outerHTML")
        assert "color: #1f62d0" in page and await doc.locator("body").get_attribute("data-ran") == "yes"
        assert page.count('src="data:image/png') == 2 and "Elsewhere" in page and "fix-retry-backoff" not in page
        assert "url(#grad)" in page and 'background: url("data:image/png' in page

        # One picture that fails to read, or a style sheet that does, is only that file missing; a picture named
        # many times is read once, and every copy put in counts toward the page's total.
        probe = await p.evaluate(
            """async () => {
              const { interactivePage } = await import('/src/files/html.ts');
              const failing = await interactivePage('<link rel="stylesheet" href="s.css"><img src="a.png" alt="A"><p>kept</p>', () => Promise.reject(new Error('not_found')));
              let reads = 0;
              const big = 'data:image/png;base64,' + 'A'.repeat(Math.ceil((7 * 1024 * 1024) / 3) * 4);
              const repeated = await interactivePage('<img src="x.png" alt="X">'.repeat(62), async () => { reads += 1; return big; });
              const small = await interactivePage('<img src="y.png">'.repeat(62), async () => 'data:image/png;base64,QUJD');
              const scripts = await interactivePage(Array.from({length:61}, (_, i) => '<script src="s' + i + '.js"></script>').join(""), async () => 'run()');
              const tooLarge = await interactivePage('<script src="big.js"></script>', async () => 'a'.repeat(8*1024*1024 + 1));
              const mixed = await interactivePage('<img src="x.png">'.repeat(3) + '<script src="app.js"></script>', async (_, kind) => kind === 'picture' ? big : 'x'.repeat(4*1024*1024));
              return {
                scripts: scripts.skipped && scripts.html.split('data:text/javascript').length - 1 === 60,
                tooLarge: tooLarge.skipped && !tooLarge.html.includes('<script src'),
                mixed: mixed.skipped && !mixed.html.includes('<script src'),
                failing: failing.html.includes('kept') && failing.html.includes('A') && !failing.html.includes('<img'),
                reads, placed: repeated.html.split(big).length - 1, skipped: repeated.skipped,
                small: small.html.split('QUJD').length - 1, smallSkipped: small.skipped,
              };
            }"""
        )
        assert probe == {"scripts": True, "tooLarge": True, "mixed": True, "failing": True, "reads": 1, "placed": 3, "skipped": True, "small": 62, "smallSkipped": False}, probe

        # Keep density descriptors and commas inside data URLs. A missing candidate leaves the fallback usable.
        responsive = await p.evaluate(
            """async () => {
              const { interactivePage } = await import('/src/files/html.ts');
              const image = 'data:image/png;base64,QUJD';
              const remote = 'https://example.org/large.png';
              const reads = [];
              const page = await interactivePage(
                '<style>@import "a.css"; @import url(b.css) screen; body{color:red}</style>' +
                '<img src="base.png" srcset="retina.png 2x">' +
                '<img srcset="a.png, b.png 2x, ' + image + ' 3x, ' + remote + ' 4x">' +
                '<picture><source srcset="c.png 320w, d.png 640w"><img src="base.png" srcset="missing.png"></picture>',
                async url => { reads.push(url); return url === "missing.png" ? null : image; });
              const result = new DOMParser().parseFromString(page.html, 'text/html');
              // Files saved with a byte order mark (common on Windows) keep standards mode and their first rule.
              const bom = await interactivePage('\\uFEFF<!doctype html><link rel="stylesheet" href="s.css"><p>x</p>', async () => '\\uFEFFp{color:red}');
              const [base, only, fallback] = result.querySelectorAll('img');
              return {
                base: base.src === image && base.srcset === image + ' 2x',
                only: only.srcset === [image, image + ' 2x', image + ' 3x', remote + ' 4x'].join(', '),
                picture: result.querySelector('picture source').srcset === image + ' 320w, ' + image + ' 640w',
                fallback: fallback.src === image && !fallback.hasAttribute('srcset'),
                styles: !page.html.includes('@import') && page.html.includes('body{color:red}'),
                reads: reads.sort(),
                bom: !bom.html.includes('\\uFEFF') && bom.html.includes('<style>p{color:red}</style>'),
              };
            }"""
        )
        assert responsive == {
            "base": True, "only": True, "picture": True, "fallback": True, "styles": True, "bom": True,
            "reads": ["a.png", "b.png", "base.png", "c.png", "d.png", "missing.png", "retina.png"],
        }, responsive

        await open_file(p, "site/widgets.html")
        await doc.get_by_text("Status widgets", exact=True).wait_for()
        page = await doc.locator("html").evaluate("e => e.outerHTML")
        assert "default-src 'none'" in page and "https://example.org/theme.css" not in page and "https://example.org/bg.png" in page
        assert "Missing" in page and 'url("data:image/png' in page
        for gone in ["javascript:", "<iframe", "<object", "<base", "refresh", "prefetch", "action=", " download", "<a href"]:
            assert gone not in page.lower(), (gone, page)
        await doc.get_by_text("Leave", exact=True).click()
        await doc.get_by_role("button", name="Send", exact=True).click()
        assert await doc.get_by_text("Status widgets", exact=True).is_visible()
        assert p.url == location and await p.title() == title
        assert not any(url.endswith(("/away", "/submit", "/pop", "/frame")) for url in requests), requests


async def desktop_diagram(browser, base):
    async with session(browser, base, sid="s04") as p:
        seen = watch_requests(p)
        await open_file(p, "docs/flow.mmd")
        drawn = p.locator(f"{PANEL} [data-diagram=drawn]")
        await drawn.wait_for()
        frame = drawn.locator("iframe")
        assert await frame.get_attribute("sandbox") == "allow-scripts"
        assert "default-src 'none'" in await frame.content_frame.locator("meta[http-equiv]").get_attribute("content")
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

        # This one-page PDF has valid UTF-8 and no NULs. A text sniff alone would show its source.
        files = json.loads((REPO / "design/fixtures/files.json").read_text())
        pdf = files["repos"]["harbor"]["binary"]["docs/architecture.pdf"]
        await p.evaluate("""pdf => {
            const bytes = Uint8Array.from(atob(pdf.src.split(",")[1]), c => c.charCodeAt(0));
            const mime = pdf.mime;
            window.cove = {hub: {
              fileApps: async () => null,
              downloadFile: async () => ({ok: true, value: {bytes, mime}}),
            }};
            window.coveDebug.state().openReader({kind: "attachment", id: "s15",
              attachment: {hubId: "sample", ref: "pdf", name: "architecture.pdf", size: bytes.length, mime}});
        }""", pdf)
        frame = page.locator("iframe[data-file-view=pdf]")
        if await p.evaluate("navigator.pdfViewerEnabled"):
            assert (await frame.get_attribute("src")).startswith("blob:")
        else:
            await page.locator("[data-file-view=none]").wait_for()
        assert await page.locator(".cm-content").count() == 0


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
    "D201": ("a >1 MiB HTML prototype runs local and CDN scripts, click handlers and fetch in isolation, with storage, cookie and history of its own while it is open, without the app, its storage, bridge, forms, pop-ups or navigation", desktop_page),
    "D203": ("a file without a view shows its name, size and the open actions, outlined; Download in the bar stages it once; no Open where no app can be asked", desktop_open_actions),
    "D204": ("a message's pictures stay above its body and its files come after it as rows; a file's name opens its read-only page with the same views", desktop_attachments),
    "D205": ("a document's link asks before leaving an unsaved draft and keeps it on Esc; after it, Back returns to the folder", desktop_doc_links),
    "D202": ("a Mermaid file and fence draw in a frame that may run only its own script, reaching nothing; a broken one says so and offers its source", desktop_diagram),
}
