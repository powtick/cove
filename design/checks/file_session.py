"""A file-panel session on a sample device and its operation log."""

from contextlib import asynccontextmanager
from harness import ST, open_desktop, still

ROOT = "/Users/mira/code/harbor.worktrees/fix-retry-backoff"
SRC = ROOT + "/src"
FILE = SRC + "/retry.ts"
COPY = SRC + "/retry 副本.ts"
PANEL = "[data-file-panel]"
TREE = "[data-file-tree]"
EDITOR = ".cm-content"
D_FILE = "window.coveDebug.files().panels.s01.file"
CHANGES = ["docs/jitter.md", "src/retry-legacy.ts", "src/retry.ts", "test/fixtures/jitter.json", "test/retry.test.ts"]


@asynccontextmanager
async def session(browser, base, sid="s01", query="", width=1500, height=800):
    p = await open_desktop(browser, base, query, width=width, height=height)
    try:
        p.set_default_timeout(4000)
        p.sid = sid
        await p.evaluate(f"{ST}.openSession('{sid}')")
        await still(p)
        yield p
        assert not p.errors, p.errors
    finally:
        await p.close()


async def log(p, action=None):
    entries = await p.evaluate("window.coveDebug.log()")
    files = [x for x in entries if x["action"].startswith("fs/")]
    assert all((x.get("session"), x.get("machine")) == (p.sid, "mini") for x in files), files
    return [x for x in files if x["action"] == action] if action else files


async def writes(p):
    return [(x["path"], x["base_version"]) for x in await log(p, "fs/write")]


def tree(p, path):
    return p.locator(f'{TREE} [data-path="{path}"]')


async def open_tree(p):
    await p.get_by_role("button", name="文件", exact=True).click()
    await p.locator(TREE).wait_for()


async def editor(p):
    await open_tree(p)
    await tree(p, SRC).click()
    await tree(p, FILE).click()
    await p.locator(EDITOR).wait_for()
    return await p.evaluate(D_FILE + ".version")


async def change(p, text="local"):
    await p.locator(EDITOR).click()
    await p.keyboard.press("Meta+KeyA")
    await p.keyboard.insert_text(text)
    await p.locator("[data-dirty]").wait_for()


async def desktop_moved_mention(browser, base):
    async with session(browser, base) as p:
        box = p.locator(".bottom-area textarea").last
        for action, draft in (("move", "a @sr b @sr"), ("click", "a @sr c @sr"), ("Enter", "a @sr b @sr")):
            await box.fill(draft)
            await p.get_by_role("option").first.wait_for()
            # A pick can arrive before the browser delivers selectionchange.
            await box.evaluate("""(box, action) => {
                box.setSelectionRange(5, 5);
                if (action === "click") document.querySelector('[role=option]')?.click();
                if (action === "Enter") box.dispatchEvent(new KeyboardEvent("keydown", {key: action, bubbles: true, cancelable: true}));
            }""", action)
            await still(p)
            assert await box.input_value() == draft, action
            assert not await p.get_by_role("listbox").count(), action
            assert await box.evaluate("box => box.selectionStart === 5 && box.selectionEnd === 5")
        assert [x["query"] for x in await log(p, "fs/search")] == ["sr"] * 3
        assert not await p.evaluate("window.coveDebug.log().some(x=>['send','queue','answer'].includes(x.action))")
