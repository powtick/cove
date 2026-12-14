"""H8: check actual labels over the row's composited background in both themes."""

from file_session import EDITOR, FILE, TREE, open_tree, session, tree
from harness import open_desktop, still
from quality import TEXT_CONTRAST


async def check(label, token):
    result = await label.evaluate(TEXT_CONTRAST, token)
    assert result["ink"] == result["expected"] and result["ratio"] >= 4.5, (label, token, result)
    return result["bg"]


async def desktop_tasks(browser, base):
    for theme in ("light", "dark"):
        p = await open_desktop(browser, base, f"theme={theme}&module=tasks")
        try:
            row = p.get_by_role("navigation", name="定时任务").locator("li button").nth(1)
            when = row.locator(".text-caption").last
            normal = await check(when, "text3")
            await row.hover()
            hover = await check(when, "text2")
            await row.click()
            await p.mouse.move(650, 50)
            await still(p)
            assert await row.get_attribute("aria-current") == "true"
            selected = await check(when, "text2")
            assert normal != hover != selected and selected != normal
            await p.get_by_role("button", name="暂停", exact=True).click()
            await still(p)
            assert await check(when, "text2") == selected
            await check(row.locator(".truncate").first, "text2")
            assert not p.errors, p.errors
        finally:
            await p.close()


async def desktop_files(browser, base):
    for theme in ("light", "dark"):
        async with session(browser, base, query=f"theme={theme}") as p:
            await open_tree(p)
            await p.get_by_role("button", name="仅显示有改动的文件").click()
            for status, token in (("D", "text3"), ("A", "git-add"), ("M", "git-mod")):
                row = p.locator(f'{TREE} [data-git="{status}"]').first
                name, letter = row.locator("span[title]"), row.locator("span.text-caption")
                await p.mouse.move(1, 1)
                normal = await check(name, token)
                await check(letter, token)
                await row.hover()
                tinted = "text2" if status == "D" else token
                assert await check(name, tinted) != normal
                await check(letter, tinted)
                # Opening a file replaces the tree. Exercise its selected CSS state in isolation.
                await p.mouse.move(1, 1)
                await row.evaluate("r => r.setAttribute('aria-selected', 'true')")
                assert await check(name, tinted) != normal
                await check(letter, tinted)
                await row.evaluate("r => r.setAttribute('aria-selected', 'false')")
            await tree(p, FILE).click()
            await p.locator(EDITOR).wait_for()
            await p.locator(".cm-git .git-mod").first.click()
            for kind in ("add", "del"):
                number = p.locator(f'[data-hunk] .bg-diff-{kind}-bg > span[aria-hidden="true"]').first
                assert (await number.inner_text()).strip().isdigit()
                await check(number, "text2")
