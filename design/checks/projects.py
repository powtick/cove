"""Project picking and the worktree form on the new session page."""

from harness import ST, open_desktop, still


async def new_page(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    pg.set_default_timeout(3500)
    await pg.evaluate(f"{ST}.newSession(null)")
    await still(pg)
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    return pg


async def worktree_errors(pg, taken):
    panel = pg.locator("[role=dialog]")
    name, branch = (panel.locator("input").first, panel.locator("input").last)
    done = panel.get_by_role("button", name="完成", exact=True)
    syntax = "只能用小写字母、数字、- 和 _"
    for field, value, active, message in (
        (name, "Bad!", "名字", syntax),
        (name, "-a", "名字", syntax),
        (name, "a" * 65, "名字", syntax),
        (name, taken, "名字", f"已有叫 {taken} 的 worktree"),
        (branch, "main", "名字", f"已有叫 {taken} 的 worktree"),
        (name, "quiet-sun", "新分支名", "分支 main 已存在"),
        (branch, "fix..login", "新分支名", syntax),
        (branch, "fix/login", None, None),
    ):
        await field.fill(value)
        invalid = panel.locator("input[aria-invalid=true]")
        reason = panel.locator("[role=alert]:visible")
        assert await done.is_disabled() == bool(message)
        # A disappearing error is inert immediately. Both its opacity and its height then go to zero.
        active_errors = panel.locator("[role=alert]:not([inert] *)")
        assert await active_errors.all_text_contents() == ([message] if message else [])
        await still(pg)
        assert not await panel.locator("[inert] [role=alert]").count()
        assert await invalid.count() == await reason.count() == int(bool(message))
        if message:
            assert await invalid.get_attribute("aria-label") == active and await reason.text_content() == message
            box = await invalid.bounding_box()
            assert (await reason.bounding_box())["y"] >= box["y"] + box["height"] - 1
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_form(browser, base):
    pg = await new_page(browser, base)
    await pg.get_by_role("menuitem", name="harbor", exact=True).hover()
    await pg.get_by_role("menuitem", name="新 worktree…").click()
    await still(pg)
    await worktree_errors(pg, "fix-retry-backoff")


async def desktop_search(browser, base):
    pg = await new_page(browser, base)
    items = pg.get_by_role("menuitem")
    assert await items.all_text_contents() == ["harbor", "导入项目…"], await items.all_text_contents()
    await items.first.hover()
    await pg.get_by_role("menuitem", name="新 worktree…").wait_for()
    await pg.keyboard.type("hAR")
    await still(pg)
    assert await items.count() == 4 and "harbor · main" in await items.first.inner_text()
    assert await items.filter(has_text="chore/deps").count() == 1
    assert await items.first.locator(".lucide-check").count() and await items.first.locator(".dot").count()
    assert not await pg.locator("[role=menuitem][aria-haspopup]").count()
    await pg.keyboard.press("Escape")
    await still(pg)
    assert await items.all_text_contents() == ["harbor", "导入项目…"], await items.all_text_contents()
    await pg.keyboard.type("z")
    assert await pg.get_by_text("没有「z」", exact=True).count()
    await pg.keyboard.press("Backspace")
    assert await items.count() == 2
    await pg.keyboard.press("Escape")
    await still(pg)
    assert not await items.count()
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    await pg.keyboard.type("fix/")
    assert await items.count() == 1 and "harbor · fix-retry-backoff" in await items.first.inner_text()
    await pg.keyboard.press("Escape")
    await pg.keyboard.type("har")
    for key in ("ArrowDown", "ArrowDown", "ArrowUp", "Enter"):
        await pg.keyboard.press(key)
    await still(pg)
    assert not await items.count()
    assert (await pg.locator("main [data-target-row] button").all_text_contents())[-1] == "harbor · fix/retry-backoff"
    assert await pg.evaluate("document.activeElement.getAttribute('aria-label')") == "提示词"
    assert not pg.errors, pg.errors
    await pg.close()


async def narrow_search(browser, base):
    pg = await open_desktop(browser, base, "data=worst&theme=light", width=400)
    pg.set_default_timeout(3500)
    await pg.locator("[data-row-key^='s:']").first.click(button="right")
    await pg.get_by_role("menuitem", name="在此处新建会话", exact=True).click()
    await still(pg)
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    await pg.keyboard.type("observ")
    await still(pg)
    items = pg.get_by_role("menuitem")
    assert await items.count() >= 2
    box = await pg.get_by_role("menu").bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= 400, box
    assert await items.evaluate_all("els=>els.every(e=>e.scrollWidth<=e.clientWidth)")
    await items.nth(1).click()
    await still(pg)
    assert not await items.count()
    assert not pg.errors, pg.errors
    await pg.close()
