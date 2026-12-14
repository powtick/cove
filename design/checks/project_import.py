"""Browsing a registered directory and importing its children on desktop."""

from harness import still
from projects import new_page


async def folders(browser, base):
    pg = await new_page(browser, base)
    await pg.get_by_role("menuitem", name="导入项目…").click()
    await still(pg)
    dialog = pg.locator("[data-folder-browser]")
    action = dialog.locator("footer button")
    code = dialog.locator("[data-browse-entry='~/code']")
    assert await action.count() == 1 and await action.inner_text() == "使用当前目录" and await action.is_disabled()
    await code.click()
    assert await action.inner_text() == "选择" and await code.get_attribute("aria-selected") == "true"
    width = (await action.bounding_box())["width"]
    await pg.keyboard.press("ArrowRight")
    await still(pg)
    assert await action.inner_text() == "使用当前目录" and await action.is_enabled()
    assert (await action.bounding_box())["width"] == width
    # Import the ordinary parent first, then browse into it again to import its child.
    await action.click()
    await dialog.wait_for(state="detached")
    await pg.click('main [aria-label="项目"]')
    await pg.get_by_role("menuitem", name="导入项目…").click()
    await code.wait_for()
    assert "已导入" in await code.inner_text()
    await code.click()
    assert await code.get_attribute("aria-selected") == "true" and await action.is_disabled()
    assert await dialog.locator("footer [title]").get_attribute("title") == "~/code"
    assert await code.locator(".lucide-chevron-right").count() == 1
    await pg.keyboard.press("Enter")
    await pg.keyboard.press("ArrowDown")
    assert await action.is_enabled()
    await pg.keyboard.press("ArrowUp")
    assert await code.get_attribute("aria-selected") == "true" and await action.is_disabled()
    await pg.keyboard.press("ArrowRight")
    await dialog.locator("[data-browse-entry='~/code/harbor']").wait_for()
    assert await action.inner_text() == "使用当前目录" and await action.is_disabled()
    rows = dialog.locator("[data-browse-entry]")
    assert not await rows.locator("button").count()
    assert await dialog.get_by_role("listbox").evaluate("e => e.scrollHeight > e.clientHeight")
    arrows = await rows.locator(".lucide-chevron-right").evaluate_all("els => els.map(e => e.getBoundingClientRect().x)")
    assert len(arrows) == await rows.count() - 1 and len(set(arrows)) == 1
    imported = dialog.locator("[data-browse-entry='~/code/harbor']")
    assert not await imported.locator(".lucide-chevron-right").count() and "已导入" in await imported.inner_text()
    await pg.keyboard.press("ArrowDown")
    assert await imported.get_attribute("aria-selected") == "true" and await action.is_disabled()
    await pg.keyboard.press("ArrowRight")
    await imported.dblclick()
    await pg.keyboard.press("Enter")
    assert await imported.get_attribute("aria-selected") == "true"
    assert "git 仓库" in await imported.get_attribute("aria-label")
    await pg.keyboard.press("ArrowDown")
    assert await action.inner_text() == "添加仓库" and (await action.bounding_box())["width"] == width
    assert await dialog.locator("footer [title]").get_attribute("title") == "~/code/homelab"
    await pg.keyboard.press("ArrowDown")
    assert await action.inner_text() == "选择"
    await pg.keyboard.press("ArrowUp")
    await pg.keyboard.press("ArrowLeft")
    assert await code.get_attribute("aria-selected") == "true"
    await code.dblclick()
    await dialog.locator("[data-browse-entry='~/code/homelab']").click()
    assert await pg.evaluate("window.coveDebug.log().filter(x=>x.action==='import_project').map(x=>x.path)") == ["~/code"]
    await pg.keyboard.press("Enter")
    await still(pg)
    log = await pg.evaluate("window.coveDebug.log().filter(x=>x.action==='import_project').map(x=>[x.machine,x.path])")
    assert log == [["mini", "~/code"], ["mini", "~/code/homelab"]] and not await dialog.count(), log
    assert await pg.locator("[data-row-key='g:mini/~%2Fcode%2Fhomelab']").count() == 1
    assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Mac mini", "homelab"]
    assert await pg.evaluate("document.activeElement.getAttribute('aria-label')") == "提示词"
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    assert await pg.get_by_role("menuitem").all_text_contents() == ["harbor", "code", "homelab", "导入项目…"]
    assert not pg.errors, pg.errors
    await pg.close()
