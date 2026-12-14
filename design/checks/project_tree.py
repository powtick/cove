"""Desktop project grouping and order."""

from harness import ST, open_desktop, still
from project_drag import MOVE_LOG


async def desktop_identity(browser, base):
    pg = await open_desktop(browser, base, "data=empty")
    pg.set_default_timeout(3000)
    await still(pg)
    groups = pg.locator("[data-row-key^='g:mini/']")
    assert await groups.count() == 2
    assert await groups.evaluate_all("els=>els.map(e=>e.dataset.rowKey)") == ["g:mini/harbor", "g:mini/harbor-copy"]
    assert all("harbor" in x and "/" not in x for x in await groups.all_text_contents())
    await groups.last.hover()
    await groups.last.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.evaluate("window.coveDebug.log().filter(x=>x.action==='new').map(x=>x.branch)") == ["mini/harbor-copy/main"]
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    assert await pg.get_by_role("menuitem", name="harbor", exact=True).evaluate_all("rs=>rs.map(r=>!!r.querySelector('.lucide-check'))") == [False, True]
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_empty(browser, base):
    pg = await open_desktop(browser, base)
    pg.set_default_timeout(3000)
    await still(pg)
    groups = pg.locator("[data-row-key^='g:']")
    assert await groups.evaluate_all("els=>els.map(e=>e.dataset.rowKey)") == [
        "g:mbp/lantern", "g:mbp/harbor", "g:mbp/notes", "g:mini/harbor"
    ]
    notes = pg.locator("[data-row-key='g:mbp/notes']")
    await notes.hover()
    assert await notes.get_by_role("button").count() == 2
    await notes.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.locator("main [data-target-row] button").all_text_contents() == ["MacBook Pro", "notes"]
    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('notes')")
    await still(pg)
    assert await groups.count() == 1 and await notes.count() == 1
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_moves(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    pg.set_default_timeout(3500)
    await still(pg)

    def action(repo, label):
        group = pg.locator(f"[data-row-key='g:mbp/{repo}'] + fieldset")
        return group.get_by_role("button", name=label, exact=True)

    groups = pg.locator("[data-row-key^='g:']")
    keys = "els => els.map(e => e.dataset.rowKey)"
    original = await groups.evaluate_all(keys)
    up, down = action("notes", "上移"), action("notes", "下移")
    assert await action("lantern", "上移").is_disabled() and await down.is_disabled()
    await pg.evaluate("""() => {
        window.steps = [];
        document.addEventListener("transitionrun", e => {
            if (e.propertyName !== "transform" || !e.target.matches('#session-tree [role=none]')) return;
            window.steps.push([e.target.firstElementChild?.dataset.rowKey, getComputedStyle(e.target).transitionDuration]);
        });
    }""")
    # Invoke the visually hidden buttons by accessible name, without a pointer hit target.
    await up.evaluate("button => button.click()")
    await still(pg)
    move = {"action": "move_project", "machine": "mbp", "workspace": "notes"}
    assert await pg.evaluate(MOVE_LOG) == [{**move, "before": "harbor"}]
    assert await groups.evaluate_all(keys) == ["g:mbp/lantern", "g:mbp/notes", "g:mbp/harbor", "g:mini/harbor"]
    assert await down.is_enabled()
    steps = await pg.evaluate("window.steps.splice(0)")
    assert ["g:mbp/notes", "0.15s"] in steps and ["g:mbp/harbor", "0.15s"] in steps, steps
    await pg.emulate_media(reduced_motion="reduce")
    await down.evaluate("button => button.click()")
    await still(pg)
    assert await pg.evaluate(MOVE_LOG) == [{**move, "before": "harbor"}, move]
    assert await groups.evaluate_all(keys) == original and await down.is_disabled()
    assert not await pg.evaluate("window.steps") and not await pg.locator("[data-project-stepping]").count()
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_fold(browser, base):
    pg = await open_desktop(browser, base)
    await still(pg)
    group = pg.locator("[data-row-key='g:mbp/lantern']")
    branch = pg.locator("[data-row-key='b:mbp/lantern/main']")
    arrow = group.locator(".lucide-chevron-right")
    assert await arrow.is_visible() and (await arrow.bounding_box())["x"] < (await group.locator(".lucide-folder").bounding_box())["x"]
    await group.hover()
    assert await arrow.is_visible()
    assert not await group.locator("[title=lantern]").count()
    await group.get_by_role("button", name="lantern").click()
    await pg.mouse.move(600, 200)
    assert await arrow.is_visible() and not await branch.count()
    assert await group.get_attribute("aria-expanded") == "false"
    await group.get_by_role("button", name="lantern").click()
    assert await branch.count() and await group.get_attribute("aria-expanded") == "true"
    await pg.mouse.move(600, 200)
    assert await arrow.is_visible() and (await arrow.bounding_box())["x"] < (await group.locator(".lucide-folder").bounding_box())["x"]
    await group.get_by_role("button", name="lantern").click()
    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('lantern')")
    await still(pg)
    assert await branch.count()
    await pg.evaluate(f"{ST}.setSearchOpen(false)")
    await still(pg)
    assert not await branch.count()
    assert not await pg.evaluate("window.coveDebug.log().length")
    await pg.evaluate(f"{ST}.openSession('s07')")
    await still(pg)
    assert await branch.count()
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_fold_keys(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    await still(pg)
    tree = pg.get_by_role("tree")
    title = tree.locator("[data-row-key='g:mbp/harbor'] button[aria-expanded]")
    stops = tree.locator("[data-row-key]")
    await tree.focus()
    await pg.keyboard.press("Home")
    assert await stops.first.get_attribute("data-cursor") is not None
    await title.click()
    assert await title.get_attribute("aria-expanded") == "false"
    assert await tree.evaluate("el => document.activeElement === el")
    async def cursor(key, prefix):
        await pg.keyboard.press(key)
        active = tree.locator("[data-cursor]")
        assert (await active.get_attribute("data-row-key")).startswith(prefix)
        assert await tree.get_attribute("aria-activedescendant") == await active.get_attribute("id")
    await cursor("ArrowDown", "g:mbp/notes")
    await cursor("ArrowUp", "g:mbp/harbor")
    await cursor("Enter", "g:mbp/harbor")
    assert await title.get_attribute("aria-expanded") == "true"
    await cursor("ArrowRight", "b:mbp/harbor/")
    if await tree.locator("[data-cursor]").get_attribute("aria-expanded") == "true":
        await cursor("ArrowLeft", "b:mbp/harbor/")
    await cursor("ArrowLeft", "g:mbp/harbor")
    await cursor("ArrowLeft", "g:mbp/harbor")
    assert await title.get_attribute("aria-expanded") == "false"
    await cursor("ArrowRight", "g:mbp/harbor")
    assert await title.get_attribute("aria-expanded") == "true"
    await pg.mouse.move(600, 200)
    assert await tree.locator("[data-project-header] button[aria-expanded]").evaluate_all("buttons => buttons.every(b => b.tabIndex === -1)")
    await pg.keyboard.press("Tab")
    assert await tree.evaluate("el => !el.contains(document.activeElement)")
    assert not await pg.evaluate("window.coveDebug.log().length")
    assert not pg.errors, pg.errors
    await pg.close()
