"""The pairing form shared by first launch and Join Domain."""

from harness import PAIR_LINK, open_desktop, still


async def pairing_form(pg, selector):
    form = pg.locator(selector).first
    await still(pg)
    assert await form.locator("input").count() == 1
    assert await form.locator("input").get_attribute("placeholder") == "cove://connect?…"
    assert not await form.locator('input[type=password], [aria-expanded]').count()
    text = await form.inner_text()
    assert all(s not in text for s in ("用户名", "密码", "账号", "登录"))
    assert "还没有中枢？运行" in text
    assert await form.locator("code").inner_text() == "cove hub setup"
    hint = await form.get_by_text("粘贴配对链接，连上你的中枢", exact=True).bounding_box()
    field = await form.locator("input").bounding_box()
    command = await form.locator("code").bounding_box()
    assert abs(hint["x"] - field["x"]) < 1 and hint["y"] < field["y"] < command["y"]
    copy = form.get_by_role("button", name="复制", exact=True)
    assert await copy.inner_text() == "复制"
    await copy.click()
    await copy.locator("svg").wait_for(timeout=2000)
    assert not pg.errors, pg.errors


async def desktop(browser, base):
    for first in (True, False):
        pg = await open_desktop(browser, base, "first=1" if first else "module=devices&theme=light")
        if first:
            assert await pg.locator("main .text-title").first.inner_text() == "Cove"
        else:
            await pg.evaluate("window.coveDebug.state().openDrawer({kind:'joinDomain'})")
            assert await pg.locator("[data-onboard-card]").count() == 0
        await pairing_form(pg, "[data-direct-connect]")
        await pg.close()


async def version_page(pg, connecting="正在连接"):
    form = pg.locator("[data-direct-connect]")
    field = form.locator("input")
    await field.fill(PAIR_LINK)
    await field.press("Enter")
    assert await form.locator("[data-connect-status]").inner_text() == connecting
    await form.locator(".text-title").wait_for(timeout=5000)
    assert not await form.locator("input").count()
    return form


async def version_gates(browser, base):
    async with await open_desktop(browser, base, "first=1&pair=client_outdated") as pg:
        form = await version_page(pg)
        assert await pg.locator("main [data-onboard-card] > svg").count() == 1
        assert await pg.locator("main .text-title").all_inner_texts() == ["需要更新 App"]
        assert not await form.locator("button, a, code").count()
        await pg.keyboard.press("Escape")
        assert await form.locator("input").input_value() == PAIR_LINK
        assert await pg.locator("main .text-title").all_inner_texts() == ["Cove"]
        assert not pg.errors, pg.errors

    async with await open_desktop(browser, base, "first=1&pair=hub_outdated") as pg:
        form = await version_page(pg)
        assert await pg.locator("main [data-onboard-card] > svg").count() == 1
        assert await pg.locator("main .text-title").all_inner_texts() == ["中枢需要更新"]
        assert await form.locator("code").inner_text() == "cove hub upgrade"
        assert await form.locator("button").count() == 2
        assert await form.get_by_role("button", name="复制").is_enabled()
        retry = form.get_by_role("button", name="重试")
        await retry.click()
        assert await retry.is_disabled()
        assert await form.locator(".text-title").inner_text() == "中枢需要更新"
        await pg.wait_for_selector("[data-direct-connect] button:disabled", state="detached")
        assert await retry.is_enabled()
        assert await form.locator("code").inner_text() == "cove hub upgrade"
        await pg.evaluate("import('/src/settings/store.ts').then(m => m.useSettings.setState({pairOutcome: 'ok'}))")
        await retry.click()
        await pg.locator("#session-tree").wait_for()
        assert not await form.count()
        assert not pg.errors, pg.errors

    async with await open_desktop(browser, base, "module=devices&pair=hub_outdated") as pg:
        await pg.evaluate("window.coveDebug.state().openDrawer({kind:'joinDomain'})")
        form = await version_page(pg)
        assert await form.locator(".text-title").inner_text() == "中枢需要更新"
        assert await form.locator("code").inner_text() == "cove hub upgrade"
        assert not await form.locator("svg:not(button svg)").count()
        assert not pg.errors, pg.errors


async def read_only_version(browser, base):
    async def check(container):
        version = container.locator(".font-mono")
        assert await version.all_inner_texts() == ["0.1.0 (1)"]
        assert (await container.inner_text()).count("0.1.0") == 1
        assert not await container.locator("button, [role=button], a").count()
        assert await version.evaluate("""el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const text = range.getBoundingClientRect();
          return text.width > 0 && [el, el.parentElement].every(node => {
            const box = node.getBoundingClientRect();
            return box.left <= text.left && text.right <= box.right;
          });
        }""")

    async with await open_desktop(browser, base, "first=1&pair=client_outdated&theme=dark&lang=en", width=400) as pg:
        async def check_card():
            card = await pg.locator("[data-onboard-card]").bounding_box()
            left = card["x"]
            right = pg.viewport_size["width"] - left - card["width"]
            assert left > 0 and abs(left - right) < 1, (left, right)

        await check_card()
        form = await version_page(pg, "Connecting")
        assert await form.locator(".text-title").inner_text() == "App update required"
        await check(form)
        await check_card()
        assert not pg.errors, pg.errors

    for query, width in (("demo&theme=light", 1280), ("worst&lang=en&theme=dark", 400), ("empty&theme=dark", 1280)):
        async with await open_desktop(browser, base, "module=settings&data=" + query, width=width) as pg:
            before = await pg.evaluate("window.coveDebug.log()")
            await pg.locator('[data-settings-nav="about"]').click(timeout=5000)
            await still(pg)
            await check(pg.locator("main .max-w-page"))
            assert await pg.evaluate("window.coveDebug.log()") == before
            assert not pg.errors, pg.errors


CASES = {
    "D95": ("Pairing version gates preserve Escape, hub upgrade, copy and retry", version_gates),
    "D98": ("About and the client version gate show the installed version once, without update controls", read_only_version),
}
