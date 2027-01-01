"""Windows node sessions on desktop: file panel, reply/tool links, @ search, Import Project and New Worktree."""

from playwright.async_api import expect as expect_ui
from file_session import EDITOR, PANEL, TREE, open_tree, session
from harness import ST, open_desktop, open_groups, still

WIN_ROOT = r"C:\Users\mira\code\beacon"
WIN_SRC = WIN_ROOT + r"\src"
WIN_RETRY = WIN_SRC + r"\retry.ts"
WIN_ADDED = WIN_SRC + r"\windows.ts"
WIN_DOCS = WIN_ROOT + r"\docs"
WIN_README = WIN_ROOT + r"\README.md"
WIN_HTML = WIN_DOCS + r"\preview.html"
WIN_JOB = WIN_ROOT + r"\src\worker\queue\job.ts"


def by_attr(scope, attr: str, value: str):
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return scope.locator(f'[{attr}="{escaped}"]')


async def win_log(p, action=None):
    entries = await p.evaluate("window.coveDebug.log()")
    files = [x for x in entries if x["action"].startswith("fs/")]
    assert all((x.get("session"), x.get("machine")) == ("s16", "win-pc") for x in files), files
    return [x for x in files if x["action"] == action] if action else files


async def windows_files_and_links(browser, base):
    """D220: Windows file panel tree/title/preview/edit/save and every reply/tool file link form."""
    async with session(browser, base, sid="s16") as p:
        # 1. File panel: title is folder name ("beacon"), tree expands with Windows paths and git marks.
        await open_tree(p)
        header = p.locator(f"{PANEL} header")
        assert await header.text_content() == "beacon", await header.text_content()
        listed = await win_log(p, "fs/list")
        assert [x["path"] for x in listed] == [WIN_ROOT], listed

        await by_attr(p.locator(TREE), "data-path", WIN_SRC).click()
        await by_attr(p.locator(TREE), "data-path", WIN_RETRY).wait_for()
        assert await by_attr(p.locator(TREE), "data-path", WIN_RETRY).get_attribute("data-git") == "M"
        assert await by_attr(p.locator(TREE), "data-path", WIN_ADDED).get_attribute("data-git") == "A"

        # Toggle "only changed files".
        toggle = p.get_by_role("button", name="仅显示有改动的文件")
        await toggle.click()
        changed = await p.locator(f"{TREE} [data-git]").evaluate_all("rows => rows.map(r => r.dataset.path)")
        assert changed == [WIN_RETRY, WIN_ADDED], changed
        await toggle.click()

        # Windows calls its trash the Recycle Bin.
        await by_attr(p.locator(TREE), "data-path", WIN_ADDED).click(button="right")
        await p.get_by_role("menuitem", name="移到回收站").wait_for()
        assert not await p.get_by_role("menuitem", name="移到废纸篓").count()
        await p.keyboard.press("Escape")

        # 2. Markdown preview with Windows relative image (`docs\arch.png`) and relative link (`src\retry.ts:3`).
        await by_attr(p.locator(TREE), "data-path", WIN_README).click()
        md_view = p.locator(f"{PANEL} [data-file-view='markdown']")
        await md_view.wait_for()
        await expect_ui(p.locator(f"{PANEL} [data-file-name]")).to_have_text("README.md")
        await md_view.locator("img[src^='data:image/png']").wait_for()
        await by_attr(md_view, "data-file", r"src\retry.ts:3").click()
        await p.locator(f"{PANEL} {EDITOR}").wait_for()
        opened = await p.evaluate("window.coveDebug.files().panels.s16.file")
        assert opened["path"] == WIN_RETRY and opened.get("at") == 3, opened

        # Edit and save on Windows path.
        await p.locator(f"{PANEL} {EDITOR}").click()
        await p.keyboard.press("Meta+KeyA")
        await p.keyboard.insert_text("export const retryDelay = () => 50;")
        await p.locator(f"{PANEL} [data-dirty]").wait_for()
        await p.keyboard.press("Meta+KeyS")
        await p.locator(f"{PANEL} [data-dirty]").wait_for(state="detached")
        writes = [x["path"] for x in await win_log(p, "fs/write")]
        assert writes == [WIN_RETRY], writes

        # Back to tree and open HTML preview with nested backslash stylesheet (`styles\theme.css`) + relative/root `url()` + image.
        await p.get_by_role("button", name="返回文件夹").click()
        await p.locator(TREE).wait_for()
        await by_attr(p.locator(TREE), "data-path", WIN_DOCS).click()
        await by_attr(p.locator(TREE), "data-path", WIN_HTML).click()
        frame = p.locator(f"{PANEL} [data-file-view='html'] iframe")
        await frame.wait_for()
        doc = frame.content_frame
        await doc.locator("img[src^='data:image/png']").wait_for()
        rendered = await doc.locator("html").evaluate("e => e.outerHTML")
        assert "#1f62d0" in rendered, rendered[:400]
        assert rendered.count('url("data:image/png') == 2, rendered[:600]

        # 3. Reply links of every Windows form + fallback suffix lookup + tool-row link.
        cases = [
            (WIN_README, WIN_README, "README.md", None),
            ("C:/Users/mira/code/beacon/package.json", WIN_ROOT + r"\package.json", "package.json", None),
            (r"\\fileserver\team\spec.md", r"\\fileserver\team\spec.md", "spec.md", None),
            (r"src\retry.ts:3", WIN_RETRY, "retry.ts", 3),
            ("src/index.ts", WIN_SRC + r"\index.ts", "index.ts", None),
            (r".\Dockerfile", WIN_ROOT + r"\Dockerfile", "Dockerfile", None),
            (r"~\Documents\todo.md", r"C:\Users\mira\Documents\todo.md", "todo.md", None),
            ("~/Documents/todo.md", r"C:\Users\mira\Documents\todo.md", "todo.md", None),
            (r"C:\Windows\System32\drivers\etc\hosts", r"C:\Windows\System32\drivers\etc\hosts", "hosts", None),
            (r"queue\job.ts:2", WIN_JOB, "job.ts", 2),
        ]
        for data_file, expected_path, expected_name, expected_line in cases:
            link = by_attr(p.locator("main"), "data-file", data_file).first
            assert await link.count() == 1, f"missing link {data_file}"
            await link.click()
            await expect_ui(p.locator(f"{PANEL} [data-file-name]")).to_have_text(expected_name)
            cur = await p.evaluate("window.coveDebug.files().panels.s16.file")
            assert cur["path"] == expected_path, (data_file, cur)
            if expected_line is not None:
                assert cur.get("at") == expected_line, (data_file, cur)
        assert [x["query"] for x in await win_log(p, "fs/search")] == ["queue/job.ts"]

        # Tool-row link inside the turn's edit step diff block.
        await p.locator("main [data-took]").first.click()
        await still(p)
        await open_groups(p)
        await p.locator('[data-step="s16/0/0"]').click()
        await still(p)
        tool_link = p.locator('[data-detail="s16/0/0"] .path-link').first
        await tool_link.wait_for()
        await tool_link.click()
        await expect_ui(p.locator(f"{PANEL} [data-file-name]")).to_have_text("retry.ts")
        cur = await p.evaluate("window.coveDebug.files().panels.s16.file")
        assert cur["path"] == WIN_RETRY, cur


async def windows_mention_and_new_session(browser, base):
    """D221 covers Windows @ search, worktree paths, importing across drives via This PC and the Mac home boundary."""
    async with session(browser, base, sid="s16") as p:
        # 1. `@` file search on Windows session.
        box = p.locator(".bottom-area textarea").last
        await box.fill("@src")
        opts = p.get_by_role("option")
        await opts.first.wait_for()
        labels = await opts.all_inner_texts()
        assert "src" in labels and r"src\retry.ts" in labels, labels

        # Picking a folder inserts `@src\` and keeps searching.
        await opts.filter(has_text="src").first.click()
        await still(p)
        assert await box.input_value() == "@src\\"
        await box.press_sequentially("ret")
        await expect_ui(p.get_by_role("option")).to_have_count(1)
        assert await p.get_by_role("option").first.inner_text() == r"src\retry.ts"
        await p.get_by_role("option").first.click()
        await still(p)
        assert await box.input_value() == "@src\\retry.ts "

    # 2. New Session folder browsing (Import Project) and New Worktree on Windows PC.
    pg = await open_desktop(browser, base)
    try:
        pg.set_default_timeout(4000)
        await pg.evaluate(f"{ST}.newSession({{ kind: 'project', machine: 'win-pc', repo: 'beacon' }})")
        await still(pg)
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Windows PC", "beacon"]

        # New Worktree preview path uses native Windows backslash.
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="beacon", exact=True).hover()
        await pg.get_by_role("menuitem", name="新 worktree…").click()
        await still(pg)
        wt_path = await pg.locator("[data-worktree-path]").inner_text()
        assert wt_path.startswith("~\\.cove\\worktrees\\beacon\\") and "/" not in wt_path, wt_path
        await pg.keyboard.press("Escape")
        await still(pg)

        # Import Project browses `~` -> `~\code` -> back up to `~` -> re-enters `~\code` and imports `compass`.
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="导入项目…").click()
        dialog = pg.locator("[data-folder-browser]")
        code_row = by_attr(dialog, "data-browse-entry", r"~\code")
        await code_row.wait_for()
        await code_row.dblclick()
        compass_row = by_attr(dialog, "data-browse-entry", r"~\code\compass")
        await compass_row.wait_for()
        field = dialog.get_by_role("textbox", name="目录路径")
        assert await field.input_value() == r"~\code"
        beacon_row = by_attr(dialog, "data-browse-entry", r"~\code\beacon")
        assert "已导入" in await beacon_row.inner_text()

        # Go back up to `~` and verify `~\code` is restored as selected.
        await dialog.get_by_role("button", name="上一级").click()
        await code_row.wait_for()
        assert await code_row.get_attribute("aria-selected") == "true"

        # Re-enter `~\code` and import `compass`.
        await code_row.dblclick()
        await compass_row.wait_for()
        await compass_row.click()
        assert await dialog.locator("footer [title]").get_attribute("title") == r"~\code\compass"
        await dialog.locator("footer button").last.click()
        await dialog.wait_for(state="detached")
        imports = await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'import_project').map(x => [x.machine, x.path])")
        assert imports == [["win-pc", r"~\code\compass"]], imports
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Windows PC", "compass"]
        # This PC is local and can't itself be imported. A drive is selectable and enterable.
        up = dialog.get_by_role("button", name="上一级目录")
        action = dialog.locator("footer button").last
        title = dialog.locator(".font-mono").first
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="导入项目…").click()
        await code_row.wait_for()
        await expect_ui(up).to_be_enabled()
        assert await action.inner_text() == "使用当前目录" and await action.is_disabled()
        await pg.keyboard.press("Enter")
        await expect_ui(field).to_have_value("~")
        await up.click()
        await expect_ui(title).to_have_text("此电脑")
        await expect_ui(field).to_have_count(0)
        await expect_ui(dialog.get_by_role("button", name="新建项目…")).to_have_count(0)
        await expect_ui(up).to_have_count(0)
        await expect_ui(dialog.locator(".lucide-hard-drive")).to_have_count(3)
        assert await action.inner_text() == "使用当前目录" and await action.is_disabled()
        await pg.keyboard.press("Enter")
        drive = by_attr(dialog, "data-browse-entry", "D:\\")
        await drive.click()
        assert await action.inner_text() == "选择" and await action.is_enabled()
        assert await dialog.locator("footer [title]").get_attribute("title") == "D:\\"
        await pg.keyboard.press("ArrowRight")
        await expect_ui(field).to_have_value("D:\\")
        await pg.keyboard.press("ArrowLeft")
        await expect_ui(drive).to_have_attribute("aria-selected", "true")
        await drive.dblclick()
        await field.fill(r"D:\code")
        await field.press("Enter")
        await by_attr(dialog, "data-browse-entry", r"D:\code\atlas").click()
        await pg.keyboard.press("Enter")
        await dialog.wait_for(state="detached")
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Windows PC", "atlas"]

        # Import a root directly, then re-open it without being able to import it twice.
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="导入项目…").click()
        await code_row.wait_for()
        await pg.keyboard.press("ArrowLeft")
        root = by_attr(dialog, "data-browse-entry", "E:\\")
        await root.click()
        await action.click()
        await dialog.wait_for(state="detached")
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Windows PC", "E:\\"]
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="导入项目…").click()
        await up.click()
        await root.click()
        assert "已导入" in await root.inner_text() and await action.is_disabled()
        await root.dblclick()
        await expect_ui(field).to_have_value("E:\\")
        await expect_ui(action).to_be_disabled()
        await up.click()
        await expect_ui(root).to_have_attribute("aria-selected", "true")
        await pg.keyboard.press("Escape")
        await dialog.wait_for(state="detached")
        imports = await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'import_project').map(x => [x.machine, x.path])")
        assert imports == [["win-pc", r"~\code\compass"], ["win-pc", r"D:\code\atlas"], ["win-pc", "E:\\"]], imports

        # A Mac still stops at its home directory.
        await pg.evaluate(f"{ST}.newSession({{ kind: 'project', machine: 'mini', repo: 'harbor' }})")
        await still(pg)
        await pg.click('main [aria-label="项目"]')
        await pg.get_by_role("menuitem", name="导入项目…").click()
        await by_attr(dialog, "data-browse-entry", "~/code").wait_for()
        await expect_ui(up).to_be_disabled()
        await pg.keyboard.press("ArrowLeft")
        await expect_ui(field).to_have_value("~")
        await expect_ui(action).to_be_disabled()
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


CASES = {
    "D220": ("Windows session file panel (tree, title, git marks, Markdown/HTML relative resources, edit/save) and every reply/tool file link form", windows_files_and_links),
    "D221": ("Windows @ search, New Worktree paths and Import Project across drives via This PC, with Mac browsing stopping at home", windows_mention_and_new_session),
}
