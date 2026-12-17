"""Repository, worktree and session rows open the same menu by a right click and by the hover button."""

from harness import open_desktop, still
from projects import ST


async def checkouts(browser, base):
    pg = await open_desktop(browser, base)
    try:
        await still(pg)
        assert not await pg.locator("[data-row-key='b:mini/harbor/chore/deps']").count()
        row = pg.locator("[data-row-key='b:mini/harbor/feat/export-csv']")
        await row.click(button="right")
        await pg.get_by_role("menu").wait_for()
        assert await pg.get_by_role("menuitem").all_text_contents() == ["在此处新建会话", "在此处打开终端"]
        await pg.keyboard.press("Escape")
        await still(pg)
        before = await pg.evaluate(f"{ST}.snap.worktrees")
        await pg.evaluate(f"{ST}.close('s04')")
        await still(pg)
        assert not await row.count()
        assert await pg.evaluate(f"{ST}.snap.worktrees") == before
        assert await pg.evaluate(f"{ST}.snap.archived.some(s=>s.id==='s04')")
        assert await pg.locator("[data-row-key='g:mini/harbor']").is_visible()
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def menus(browser, base):
    pg = await open_desktop(browser, base)
    pg.set_default_timeout(5000)
    await still(pg)
    log = "window.coveDebug.log().filter(x=>x.action==='remove_project')"

    async def show(key, more, offline=False):
        row = pg.locator(f"[data-row-key='{key}']")
        await row.hover()
        buttons = row.locator("[data-row-actions] button")
        labels = ["更多"] if offline or key.startswith("s:") else ["更多", "新会话"]
        assert await buttons.evaluate_all("bs=>bs.map(b=>b.ariaLabel)") == labels
        sizes = await buttons.evaluate_all("""bs=>bs.map(b=>[b.offsetWidth,b.offsetHeight,b.querySelector('svg').getBoundingClientRect().width])""")
        assert sizes == [[28, 28, 14]] * len(labels), (key, sizes)
        if len(labels) == 2:
            assert await buttons.last.locator("svg.lucide-square-pen").count() == 1
        if more:
            await buttons.first.click()
        else:
            await row.click(button="right")
        await pg.get_by_role("menu").wait_for()
        await still(pg)
        return await pg.get_by_role("menuitem").evaluate_all("""items => items.map(i =>
          [i.textContent.trim(), i.matches('[aria-disabled=true], [data-disabled]'), i.classList.contains('text-err')])""")

    async def escape():
        await pg.keyboard.press("Escape")
        await still(pg)

    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('chore/deps')")
    await still(pg)
    assert not await pg.locator("[data-row-key='b:mini/harbor/chore/deps']").count()
    await pg.evaluate(f"{ST}.setQuery(''); {ST}.setSearchOpen(false)")
    await still(pg)

    for key, first, last in [
        ("g:mbp/harbor", "在此处新建会话", "移除项目"),
        ("b:mbp/lantern/feat/plugin-api", "在此处新建会话", None),
        ("s:s07", "在此处新建会话", "关闭会话"),
    ]:
        right = await show(key, False)
        await escape()
        more = await show(key, True)
        await escape()
        assert right == more and more[0][0] == first, (key, right, more)
        if last:
            assert more[-1][0].startswith(last) and more[-1][-1], more
            if key.startswith("g:"):
                assert more[-1][1]
        else:
            assert [x[0] for x in more] == ["在此处新建会话", "在此处打开终端"] and not any(x[-1] for x in more), more
    assert not await pg.evaluate(log)
    await pg.evaluate(f"{ST}.setConnection('machine')")
    await still(pg)
    away = [["在此处新建会话", True, False], ["在此处打开终端", True, False]]
    # Its running terminal (zsh) still opens: its page says the device is away.
    assert await show("g:mini/harbor", True, offline=True) == [*away, ["zsh", False, False], ["置顶仓库", False, False], ["移除项目", True, True]]
    await escape()
    row = pg.locator("[data-row-key='b:mini/harbor/feat/export-csv']")
    await row.hover()
    assert await row.locator("[data-row-actions] button").evaluate_all("bs=>bs.map(b=>b.ariaLabel)") == ["更多"]
    await row.click(button="right")
    await pg.get_by_role("menu").wait_for()
    await still(pg)
    assert await pg.get_by_role("menuitem").evaluate_all("""items => items.map(i =>
      [i.textContent.trim(), i.matches('[aria-disabled=true], [data-disabled]'), i.classList.contains('text-err')])""") == away
    await escape()
    await pg.evaluate(f"{ST}.setConnection('sample')")
    await still(pg)
    folder = """e=>e.querySelector('.lucide-folder').getBoundingClientRect().left"""
    empty = pg.locator("[data-row-key='g:mbp/notes']")
    full = pg.locator("[data-row-key='g:mbp/harbor']")
    assert not await empty.get_attribute("aria-expanded")
    assert await empty.evaluate(folder) == await full.evaluate(folder)

    async def remove(key, cancel=False):
        menu = await show(key, True)
        assert menu[-1] == ["移除项目", False, True], menu
        await pg.get_by_role("menuitem", name="移除项目").click()
        confirm = pg.locator("[data-confirm]")
        await confirm.wait_for()
        await still(pg)
        assert "重新导入" in await confirm.inner_text()
        assert await pg.evaluate("document.activeElement.textContent") == "取消"
        if cancel:
            await escape()
        else:
            await confirm.get_by_role("button", name="移除", exact=True).click()
            await still(pg)

    notes = pg.locator("[data-row-key='g:mbp/notes']")
    await remove("g:mbp/notes", True)
    assert await notes.is_visible() and not await pg.evaluate(log)
    await notes.hover()
    await notes.get_by_role("button", name="新会话").click()
    await still(pg)
    await pg.locator("main textarea").fill("keep this draft")
    await remove("g:mbp/notes")
    assert not await notes.count()
    assert await pg.locator("main textarea").input_value() == "keep this draft"
    assert "notes" not in await pg.locator("main [data-target-row]").inner_text()
    assert await pg.evaluate(log) == [{"action": "remove_project", "machine": "mbp", "workspace": "notes"}]
    assert await pg.evaluate(f"{ST}.snap.folders.some(f=>f.machine==='mbp' && f.folders.some(x=>x.name==='notes'))")
    await pg.evaluate(f"{ST}.importProject('mbp','~/notes',false)")
    await still(pg)
    assert await pg.locator("[data-project-header][data-row-key^='g:mbp/']", has_text="notes").count() == 1
    # An archived conversation restores the exact registration at the end, including its main checkout.
    closed = await pg.evaluate(f"""{ST}.snap.sessions.filter(s=>s.machine==='mbp' && s.repo==='harbor').map(s=>s.id)""")
    assert closed
    for sid in closed:
        await pg.evaluate(f"{ST}.close('{sid}')")
    await still(pg)
    await remove("g:mbp/harbor")
    assert not await pg.locator("[data-row-key='g:mbp/harbor']").count()
    await pg.evaluate(f"{ST}.restore('{closed[0]}')")
    await still(pg)
    assert await pg.evaluate(f"{ST}.snap.projects.filter(p=>p.machine==='mbp').at(-1).name") == "harbor"
    assert await pg.evaluate(f"{ST}.snap.worktrees.some(w=>w.machine==='mbp' && w.repo==='harbor' && w.main)")
    # Once every session is archived, only the project remains.
    await pg.evaluate(f"""() => {{
      const s = {ST};
      for (const item of s.snap.sessions.filter(x=>x.machine==='mini' && x.repo==='harbor')) s.close(item.id);
    }}""")
    await still(pg)
    branches = pg.locator("[data-row-key^='b:mini/harbor/']")
    assert not await branches.count()
    assert await pg.locator("[data-row-key='g:mini/harbor']").get_attribute("aria-expanded") is None
    clean = "mini/harbor/feat/export-csv"
    assert await pg.evaluate(f"{ST}.snap.archived.some(s=>s.id==='s04')")
    await pg.evaluate(f"{ST}.restore('s04')")
    await still(pg)
    assert await pg.locator(f"[data-row-key='b:{clean}']").is_visible()
    assert await show("b:" + clean, False) == [["在此处新建会话", False, False], ["在此处打开终端", False, False]]
    assert not pg.errors, pg.errors
    await pg.close()

    pg = await open_desktop(browser, base, "data=empty")
    pg.set_default_timeout(5000)
    await still(pg)
    assert not await pg.locator("[data-row-key^='b:']").count()
    await remove("g:mini/harbor-copy")
    assert await pg.evaluate(log) == [{"action": "remove_project", "machine": "mini", "workspace": "harbor-copy"}]
    assert await pg.locator("[data-row-key='g:mini/harbor']").is_visible()
    assert await pg.evaluate(f"{ST}.snap.worktrees.filter(w=>w.machine==='mini').map(w=>w.project)") == ["harbor"]
    assert not pg.errors, pg.errors
    await pg.close()


async def refused(browser, base):
    for offline in (False, True):
        pg = await open_desktop(browser, base, "lang=en" if offline else "")
        pg.set_default_timeout(5000)
        if offline:
            await pg.evaluate(f"{ST}.importProject('mini','~/testdir',false)")
        await pg.evaluate(f"{ST}.setSidebarWidth(220)")
        await still(pg)
        row = pg.locator("[data-project-header]", has_text="testdir") if offline else pg.locator("[data-row-key='g:mbp/notes']")
        await row.click(button="right")
        await pg.get_by_role("menuitem", name="Remove Project" if offline else "移除项目").click()
        confirm = pg.locator("[data-confirm]")
        await confirm.wait_for()
        await still(pg)
        if offline:
            await pg.evaluate(f"{ST}.setConnection('machine')")
        else:
            await pg.evaluate(f"""{ST}.create({{machine:"mbp",repo:"notes",branch:"",agent:"claude"}}, "新会话")""")
        await still(pg)
        await confirm.get_by_role("button", name="Remove" if offline else "移除", exact=True).click()
        error = row.locator("..").locator("[data-project-error]")
        await error.wait_for()
        await still(pg)
        if not offline:
            assert await pg.locator("[data-subline]").inner_text() == "MacBook Pro"
        assert await row.is_visible() and not await pg.evaluate("window.coveDebug.log().some(x=>x.action==='remove_project')")
        code = "host_unreachable" if offline else "repo_has_sessions"
        assert code not in await error.inner_text()
        text = await error.get_by_role("status").inner_text()
        assert text == ("Couldn’t remove project: Device offline" if offline else "无法移除项目：还有 1 个会话没关"), text
        await error.get_by_role("button", name="Details" if offline else "详情").click()
        await still(pg)
        assert await error.locator("code").inner_text() == code
        assert await error.evaluate("""e => {
            const box = n=>n.getBoundingClientRect(), row = e.parentElement, next = row.nextElementSibling;
            return e.scrollWidth <= e.clientWidth && box(e).bottom <= box(row).bottom+1 &&
              (!next || box(row).bottom <= box(next).top+1);
        }""")
        await error.get_by_role("button", name="Close" if offline else "关闭", exact=True).click()
        await still(pg)
        assert not await error.count() and await row.is_visible()
        assert not pg.errors, pg.errors
        await pg.close()
