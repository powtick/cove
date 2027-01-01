"""The inbox (design/inbox.md): what waits by type and tab, a session opened beside it, ticking off, putting off and undo."""

from harness import ST, hold_hub, open_desktop, settled, still

INBOX = "data=topics&module=inbox"
# Every row: its entry, its words, its session or automation, and what its end says.
ROWS = """[...document.querySelectorAll('[data-inbox] section')].map((s) => [s.querySelector('h2').innerText,
  [...s.querySelectorAll('[data-entry], [data-inbox-topic]')].map((e) => e.innerText.trim().split('\\n').filter(Boolean))])"""
TABS = "[...document.querySelectorAll('[data-inbox] [role=radio]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())"
RAIL = "[...document.querySelectorAll('.rail-item')].slice(0, 6).map((e) => [e.title, e.querySelector('.rail-count')?.innerText ?? e.querySelector('.rail-dot')?.dataset.attention ?? null])"
PANES = "[...document.querySelectorAll('[data-pane]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.pane, Math.round(r.left), Math.round(r.width)]; })"
LOG = f"{ST}.log.filter((r) => r.action.startsWith('inbox/') || r.action === 'answer').map((r) => [r.action, r.entry ?? r.session])"


async def opened(browser, base, query=INBOX, width=1440, height=900):
    pg = await open_desktop(browser, base, query, width, height)
    pg.set_default_timeout(5_000)
    return pg


async def tab(pg, name):
    await pg.get_by_role("radio", name=name).click()
    await still(pg)


async def act(pg, entry, name):
    row = pg.locator(f"[data-entry='{entry}']")
    await row.hover()
    await row.get_by_role("button", name=name, exact=True).click()
    await settled(pg)


async def page(browser, base):
    pg = await opened(browser, base)
    try:
        # One number for every domain; what the sessions and the topics wait for is said here alone.
        rail = await pg.evaluate(RAIL)
        assert rail == [["话题", None], ["会话", None], ["收件箱", "8"], ["自动化", "error"], ["插件", "error"], ["设备", "error"]], rail
        assert await pg.evaluate(TABS) == ["待处理 8", "未读 5", "稍后 1"]
        rows = await pg.evaluate(ROWS)
        assert rows == [
            ["会话", [["请求确认：部署预览环境", "部署预览环境", "10:27"], ["新手指南发布到哪里？", "发布新手指南", "10:22"], ["旧的签名要不要再兼容一个月？", "梳理 webhook 签名校验", "10:12"]]],
            ["话题", [["实", "长列表性能", "1"], ["工", "插件系统", "1"], ["工", "账单导出", "2"]]],
            ["自动化", [["设备离线", "依赖巡检", "09:00"]]],
        ], rows
        # A topic's own are behind its number; it is red while one of them failed.
        colors = await pg.evaluate("[...document.querySelectorAll('[data-inbox-topic]')].map((e) => getComputedStyle(e.querySelector('.tabular-nums')).color)")
        assert colors[0] == colors[1] != colors[2], colors
        await pg.click("[data-inbox-topic=t-export]")
        await still(pg)
        assert (await pg.evaluate(ROWS))[1][1][2:] == [["工", "账单导出", "2"], ["请求批准：git push -u origin fix/retry-backoff", "重试退避加上抖动", "10:24"], ["本轮执行失败", "本地跑通集成测试", "10:18"]]

        # One type alone, and how many the others have.
        await pg.click("[data-inbox-type] button")
        await still(pg)
        assert await pg.evaluate("[...document.querySelectorAll('[role=menuitem]')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())") == ["全部类型", "会话 3", "话题 4", "自动化 1", "插件"]
        await pg.get_by_role("menuitem", name="自动化").click()
        await still(pg)
        assert [g[0] for g in await pg.evaluate(ROWS)] == ["自动化"] and await pg.evaluate(TABS) == ["待处理 1", "未读", "稍后"]
        await tab(pg, "稍后")
        assert "自动化里没有放到稍后的事" in await pg.locator("[data-inbox]").inner_text()
        await pg.click("[data-inbox-type] button")
        await pg.get_by_role("menuitem", name="全部类型").click()
        await tab(pg, "待处理")

        # The domain filter narrows the page, not the number; one line leads to the rest.
        await pg.evaluate(f"{ST}.setScope('lab')")
        await still(pg)
        assert await pg.evaluate(RAIL) == rail
        first = int((await pg.evaluate(TABS))[0].split()[1])
        await pg.get_by_role("button", name=f"其他域还有 {8 - first} 项待处理").click()
        await still(pg)
        assert await pg.evaluate(f"{ST}.scope") is None and await pg.evaluate(TABS) == ["待处理 8", "未读 5", "稍后 1"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def moving(browser, base):
    pg = await opened(browser, base)
    try:
        # What an agent stands still for can be put off, never ticked off.
        waits = pg.locator("[data-entry='s14/card']")
        await waits.hover()
        assert [await waits.get_by_role("button", name=n, exact=True).count() for n in ("稍后", "已处理")] == [1, 0]
        # Ticked off it leaves every number at once; its row stays where it was, faded, with one way back.
        await act(pg, "i1", "已处理")
        row = pg.locator("[data-entry=i1]")
        assert await pg.evaluate(TABS) == ["待处理 7", "未读 5", "稍后 1"] and (await pg.evaluate(RAIL))[2][1] == "7"
        assert await row.get_attribute("data-moved") == "" and await row.get_by_role("button").all_inner_texts() == ["", "撤销"]
        assert [r[1] for r in (await pg.evaluate(ROWS))[0][1]] == ["部署预览环境", "发布新手指南", "梳理 webhook 签名校验"]
        await row.get_by_role("button", name="撤销").click()
        await still(pg)
        assert await row.get_attribute("data-moved") is None and await pg.evaluate(TABS) == ["待处理 8", "未读 5", "稍后 1"]
        # Left alone, the row goes by itself a few seconds later.
        await act(pg, "i1", "已处理")
        await act(pg, "s14/card", "稍后")
        assert await pg.evaluate(TABS) == ["待处理 6", "未读 5", "稍后 2"]
        await pg.wait_for_function("() => !document.querySelector('[data-moved]')", timeout=8_000)
        assert [r[1] for r in (await pg.evaluate(ROWS))[0][1]] == ["部署预览环境"]
        # Under Later it can go back among the others, or away.
        await tab(pg, "稍后")
        await act(pg, "s14/card", "移回")
        await act(pg, "i7", "已处理")
        assert await pg.evaluate(TABS) == ["待处理 7", "未读 5", "稍后"]
        assert await pg.evaluate(LOG) == [["inbox/done", "i1"], ["inbox/restore", "i1"], ["inbox/done", "i1"], ["inbox/later", "s14/card"], ["inbox/restore", "s14/card"], ["inbox/done", "i7"]]

        # With the keyboard: ↑ ↓ go through the rows, and Undo has the focus the pressed button had.
        await tab(pg, "未读")
        await pg.locator("[data-row]").first.focus()
        await pg.keyboard.press("ArrowDown")
        at = "document.activeElement.closest('[data-entry]')?.dataset.entry ?? document.activeElement.dataset.inboxTopic"
        assert await pg.evaluate(at) == await pg.evaluate("[...document.querySelectorAll('[data-row]')].map((e) => e.closest('[data-entry]')?.dataset.entry ?? e.dataset.inboxTopic)[1]")
        await pg.locator("[data-entry=i5] [aria-label=已处理]").focus()
        await pg.keyboard.press("Enter")
        await settled(pg)
        assert await pg.evaluate("[document.activeElement.innerText, document.activeElement.closest('[data-entry]')?.dataset.entry]") == ["撤销", "i5"]
        # Nothing left to do, but something to read: a green dot, no number.
        await pg.evaluate("(() => { const s = window.coveDebug.state(); for (const x of s.snap.sessions) if (['asking', 'failed'].includes(x.phase)) s.simulate(x.id, 'running'); })()")
        await tab(pg, "待处理")
        await act(pg, "i2", "已处理")
        assert (await pg.evaluate(RAIL))[2] == ["收件箱", "done"], (await pg.evaluate(RAIL), await pg.evaluate(ROWS))
        await pg.wait_for_function("() => !document.querySelector('[data-moved]')", timeout=8_000)
        assert "没有待处理的事" in await pg.locator("[data-inbox]").inner_text()
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def beside(browser, base):
    pg = await opened(browser, base)
    try:
        await pg.click("[data-entry='s14/card'] > button")
        await still(pg)
        # The session opens next to the list, which stays; the row keeps its place and is only looked at.
        assert await pg.evaluate(PANES) == [["s14", 747, 693]], await pg.evaluate(PANES)
        row = pg.locator("[data-entry='s14/card']")
        assert await row.get_attribute("data-seen") == "" and await row.get_attribute("data-on") == "" and await pg.evaluate(f"{ST}.module") == "inbox"
        assert await pg.evaluate(TABS) == ["待处理 8", "未读 5", "稍后 1"]
        # Answered there, it leaves by itself, and the session goes on beside the list.
        await pg.evaluate(f"{ST}.answer('s14', 'x', 'done', 'running')")
        await still(pg)
        assert await row.count() == 0 and await pg.evaluate(TABS) == ["待处理 7", "未读 5", "稍后 1"]
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s14"]
        # The drawer stays with the page; Esc closes it, Forward opens it again.
        await pg.keyboard.press("Meta+Digit2")
        await still(pg)
        assert await pg.evaluate(f"{ST}.module") == "sessions"
        await pg.keyboard.press("Meta+Digit3")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s14"]
        await pg.evaluate("document.activeElement?.blur()")
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.evaluate(PANES) == []
        await pg.keyboard.press("Meta+BracketRight")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s14"]
        # Another takes its place; one in a topic says so in its bar, and leads there.
        await pg.click("[data-inbox-topic=t-export]")
        await pg.click("[data-entry='s01/card'] > button")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s01"]
        await pg.get_by_role("button", name="打开话题「账单导出」").click()
        await still(pg)
        assert await pg.evaluate(f"[{ST}.module, {ST}.topicPage.id]") == ["topics", "t-export"]
        # One in no topic leads to the sessions page.
        await pg.keyboard.press("Meta+Digit3")
        await pg.evaluate(f"{ST}.openBeside('s14')")
        await still(pg)
        await pg.get_by_role("button", name="在会话页打开").click()
        await still(pg)
        assert await pg.evaluate(f"[{ST}.module, {ST}.detail.id]") == ["sessions", "s14"]
        # A run that never got a session leads to its automation.
        await pg.keyboard.press("Meta+Digit3")
        await pg.click("[data-entry=i2] > button")
        await still(pg)
        assert await pg.evaluate(f"[{ST}.module, {ST}.task]") == ["tasks", "t1"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def widths(browser, base):
    """Wide the list and the session share the window, below 852 the session covers the list; no text runs out of its row."""
    pg = await opened(browser, base, "data=worst&module=inbox&lang=en", 1440, 800)
    try:
        over = "[...document.querySelectorAll('[data-inbox] *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible' && e.clientWidth > 0).map((e) => e.className)"
        for width in (1440, 1100, 852, 851, 720, 500):
            await pg.set_viewport_size({"width": width, "height": 800})
            await still(pg)
            assert await pg.evaluate(over) == [], (width, await pg.evaluate(over))
            await pg.locator("[data-entry] > button[data-row]").first.click()
            await still(pg)
            [[_, left, wide]] = await pg.evaluate(PANES)
            covers = width < 852
            assert (await pg.locator("[data-beside][data-over]").count() == 1) == covers, width
            assert wide >= 399 or width < 720, (width, wide)
            if not covers:
                assert await pg.evaluate(over) == [], (width, "beside", await pg.evaluate(over))
                assert await pg.locator(".inbox-tabs").evaluate("(e) => e.getBoundingClientRect().top > e.closest('header').querySelector('h1').getBoundingClientRect().bottom") == (width == 852)
                head = await pg.evaluate("[...document.querySelectorAll('.page-head > .page-column > *')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; })")
                assert all(b <= left for _, b in head), (width, head, left)
            await pg.evaluate(f"{ST}.closeBeside()")
            await still(pg)
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def plugin_approval(browser, base):
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en")
    try:
        row = pg.locator("[data-entry=plugin-approval] [data-row]")
        assert "Mail · team@example.net" in await pg.locator("[data-entry=plugin-approval]").inner_text()
        assert await pg.locator("[data-entry=plugin-approval] [data-plugin-mark] [data-agent-badge]").count()==1
        tile = pg.locator("[data-inbox] [data-automation-mark=t6]")
        assert await tile.locator("[data-agent-badge]").count() == 1
        assert await tile.locator(".rounded-plugin svg.lucide-zap").count() == 1
        await row.click()
        panel = pg.locator("[data-approval=plugin-approval]")
        await panel.get_by_text("Mail · team@example.net", exact=False).wait_for()
        assert "mail__send" not in await panel.inner_text()
        assert "Thanks,\nAri" in await panel.inner_text()
        await pg.keyboard.press("Escape")
        await panel.wait_for(state="detached")
        await row.click()
        note = panel.get_by_role("textbox")
        single = await note.bounding_box()
        for label in ("Deny", "Send"):
            button = await panel.get_by_role("button", name=label, exact=True).bounding_box()
            assert abs(single["y"] - button["y"]) < 1 and abs(single["height"] - button["height"]) < 1, (single, button)
        await note.fill("Try tomorrow\nin the afternoon")
        multi = await note.bounding_box()
        button = await panel.get_by_role("button", name="Return for changes", exact=True).bounding_box()
        assert multi["height"] > single["height"], multi
        assert abs(multi["y"] + multi["height"] - button["y"] - button["height"]) < 1, (multi, button)
        await note.fill("Try tomorrow")
        for width in (852, 500, 1100):
            await pg.set_viewport_size({"width": width, "height": 720})
            await still(pg)
            assert (await panel.get_attribute("data-over") is not None) == (width < 852)
            assert await panel.evaluate("(e) => e.scrollWidth <= e.clientWidth + 1")
            assert await note.input_value() == "Try tomorrow", (width, await note.input_value())
        assert not await panel.get_by_role("button", name="Send",exact=True).count()
        await panel.get_by_role("button", name="Return for changes",exact=True).click()
        await row.wait_for(state="detached")
        assert await pg.evaluate(f"{ST}.log.filter(r=>r.action==='plugin/answer').map(r=>r.entry)") == ["plugin-approval"]
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def check_session_origin(pg, entry):
    await pg.locator("[data-beside] [data-pane]").wait_for()
    selected = await pg.locator("[data-entry][data-on]").evaluate_all("rows => rows.map(row => row.dataset.entry)")
    assert selected == [entry], selected


async def card_choices(browser,base):
    for key, lang in (("choice", "en"), ("unknown", "en"), ("fallback", "en"), ("fallback", "zh"), ("trash", "en"), ("reply", "zh")):
        pg = await opened(browser,base,f"data=demo&module=inbox&lang={lang}&card={key}")
        try:
            await pg.locator("[data-entry=plugin-approval] [data-row]").click()
            card=pg.locator("[data-approval]")
            await card.get_by_role("textbox").wait_for()
            if key=="choice":
                assert await card.locator("img").count()==0
                radio=card.get_by_role("radio").last
                await radio.check()
                await card.get_by_role("checkbox").last.check()
                await card.get_by_role("textbox").fill("Later")
                await card.get_by_role("button",name="View session here").click()
                await check_session_origin(pg, "plugin-approval")
                await pg.get_by_role("button",name="Back to card").click()
                assert await card.get_by_role("textbox").input_value()=="Later"
                assert await radio.is_checked() and await card.get_by_role("checkbox").last.is_checked()
                await card.get_by_role("textbox").fill("")
                await card.get_by_role("button",name="Open in Sessions",exact=True).click()
                await pg.locator("main[data-pane]").wait_for()
            elif key=="unknown":
                assert "Update the app to approve" in await card.inner_text()
                assert not await card.get_by_role("button",name="Send",exact=True).count()
                await card.get_by_role("button",name="Deny",exact=True).click()
            elif key=="fallback":
                assert "docs/setup.md" in await card.inner_text()
                label = "Approve" if lang == "en" else "批准"
                assert await card.get_by_role("button", name=label, exact=True).is_visible()
            else:
                text = await card.inner_text()
                assert ("Lee <lee@example.net>" if lang == "en" else "小林 <lee@example.net>") in text
                stamp = "Dec 30 10:01" if lang == "en" else "12月30日 10:01"
                assert stamp in text, text
                assert not await card.locator("a").count()
                await pg.locator("[data-entry=i1] [data-row]").click()
                await check_session_origin(pg, "i1")
            assert not pg.errors,pg.errors
        finally:
            await pg.close()


CARD_ROW = "[data-entry=plugin-approval] [data-row]"


async def card_draft(browser, base):
    """What was picked and written stays with its request, however the card was left; spaces alone are no revision."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=choice")
    try:
        row, card = pg.locator(CARD_ROW), pg.locator("[data-approval]")
        note, radio = card.get_by_role("textbox"), card.get_by_role("radio").last
        await row.click()
        await note.fill("  ")
        assert await card.get_by_role("button", name="Deny", exact=True).is_visible()
        await note.fill("Try Monday")
        await radio.check()
        leave = {
            "×": lambda: card.get_by_role("button", name="Close").click(),
            "another row": lambda: pg.locator("[data-entry=i1] [data-row]").click(),
        }
        for how, go in leave.items():
            await go()
            await card.wait_for(state="detached")
            await row.click()
            assert await note.input_value() == "Try Monday" and await radio.is_checked(), how
        await card.get_by_role("button", name="Return for changes", exact=True).click()
        await row.wait_for(state="detached")
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def card_attachment(browser, base):
    """The attachment viewer covers a pending request without consuming or resetting it."""
    for theme in ("light", "dark"):
        pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=choice&theme=" + theme, height=440)
        try:
            await pg.locator(CARD_ROW).click()
            card = pg.locator("[data-approval]")
            radio, checkbox = card.get_by_role("radio").last, card.get_by_role("checkbox").last
            await radio.check()
            await checkbox.check()
            await card.get_by_role("textbox").fill("Monday")
            file = card.locator("[data-approval-file]")
            await file.scroll_into_view_if_needed()
            assert await file.inner_text() == "Review notes.txt"
            body = card.locator("[data-card-body]")
            position = await body.evaluate("e => e.scrollTop")
            assert position > 0
            await file.click()
            page = pg.locator("[data-attachment-page]")
            await page.get_by_text("Review the billing export on Friday.", exact=False).first.wait_for()
            if theme == "light":
                await page.get_by_role("button", name="Back", exact=True).click()
            else:
                await pg.keyboard.press("Escape")
            await file.wait_for()
            assert await radio.is_checked() and await checkbox.is_checked()
            assert await card.get_by_role("textbox").input_value() == "Monday"
            assert await body.evaluate("e => e.scrollTop") == position
            assert await file.evaluate("e => document.activeElement === e")
            assert await pg.locator(CARD_ROW).count() == 1
        finally:
            await pg.close()


async def card_covered(browser, base):
    """The session opened from a card lies over it with × where the card has it: Back shows the card as it was, × closes both."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=reply", height=420)
    try:
        card = pg.locator("[data-approval]")
        await pg.locator(CARD_ROW).click()
        await card.get_by_role("textbox").wait_for()
        body = card.locator(".overflow-y-auto")
        await body.evaluate("(e) => { e.scrollTop = 40; e.dataset.same = ''; }")
        close = pg.locator("[data-approval], [data-beside]").get_by_role("button", name="Close the session at the side")
        crossed = await close.bounding_box()
        region = "(e) => getComputedStyle(e).getPropertyValue('app-region')"
        assert [await e.evaluate(region) for e in (close.locator("xpath=ancestor::header"), close)] == ["drag", "no-drag"]
        await card.get_by_role("button", name="View session here").click()
        await check_session_origin(pg, "plugin-approval")
        assert not await card.is_visible() and await close.bounding_box() == crossed
        await pg.get_by_role("button", name="Back to card").click()
        assert await body.evaluate("(e) => [e.scrollTop, 'same' in e.dataset]") == [40, True]
        await card.get_by_role("button", name="View session here").click()
        await close.click()
        await pg.locator("[data-beside]").wait_for(state="detached")
        assert await card.count() == 0
        # Its row has the focus again, but only the keyboard or the pointer puts Later in the time's place.
        await pg.mouse.move(4, 4)
        time = pg.locator("[data-entry=plugin-approval] .inbox-time")
        assert await time.is_visible()
        await pg.keyboard.press("ArrowDown")
        await pg.keyboard.press("ArrowUp")
        assert not await time.is_visible()
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def card_keys(browser, base):
    """Esc takes one layer at a time, and Return in the revision box returns the request, never approves it."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=choice")
    try:
        row, card = pg.locator(CARD_ROW), pg.locator("[data-approval]")
        note = card.get_by_role("textbox")
        await row.click()
        await note.wait_for()
        await pg.click("[data-inbox-type] button")
        await pg.get_by_role("menu").wait_for()
        await pg.keyboard.press("Escape")
        await pg.get_by_role("menu").wait_for(state="detached")
        assert await card.is_visible()
        await note.fill("Try Monday")
        await pg.keyboard.press("Escape")
        assert await card.is_visible() and not await note.evaluate("(e) => e === document.activeElement")
        await pg.keyboard.press("Escape")
        await card.wait_for(state="detached")
        await row.click()
        await card.get_by_role("radio").last.click()
        await pg.keyboard.press("Escape")
        await card.wait_for(state="detached")

        await row.click()
        await note.fill("")
        await pg.keyboard.press("Enter")
        await still(pg)
        assert await note.input_value() == "" and await card.is_visible()
        await pg.keyboard.type("Try Monday")
        await pg.keyboard.press("Shift+Enter")
        await pg.keyboard.type("at ten")
        assert await note.input_value() == "Try Monday\nat ten"
        assert not await pg.evaluate(f"{ST}.log.some((r) => r.action === 'plugin/answer')")
        await pg.keyboard.press("Enter")
        await row.wait_for(state="detached")
        assert await pg.evaluate(f"{ST}.log.filter((r) => r.action === 'plugin/answer').length") == 1
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


# Where the keyboard is: a row's entry, the card's text or one of its buttons, the session beside, or nowhere.
HELD = """(() => { const e = document.activeElement; const at = (q) => e.closest(q);
  return at('[data-entry]')?.dataset.entry ?? (at('[data-card-body]') === e ? 'card' : at('[data-approval], [data-event-card]') ? e.getAttribute('aria-label') ?? e.innerText : at('[data-beside]') ? 'session' : null); })()"""


async def card_focus(browser, base):
    """The keyboard goes along: into the card but on none of its buttons, into its session and back, then to the next row."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en")
    try:
        row, card = pg.locator(CARD_ROW), pg.locator("[data-approval]")
        order = await pg.evaluate("[...document.querySelectorAll('[data-entry]')].map((e) => e.dataset.entry)")
        after = order[order.index("plugin-approval") + 1]
        await row.focus()
        await pg.keyboard.press("Enter")
        await card.get_by_role("textbox").wait_for()
        assert await pg.evaluate(HELD) == "card"
        # A second Return, pressed too soon, approves nothing.
        await pg.keyboard.press("Enter")
        await still(pg)
        assert await card.is_visible()
        for close in ("Escape", "×"):
            await card.get_by_role("button", name="View session here").press("Enter")
            await pg.locator("[data-beside]").wait_for()
            assert await pg.evaluate(HELD) == "session"
            if close == "×":
                await pg.locator("[data-beside]").get_by_role("button", name="Close the session at the side").press("Enter")
                break
            await pg.keyboard.press("Escape")
            await card.wait_for()
            assert await pg.evaluate(HELD) == "View session here"
            await pg.keyboard.press("Escape")
            await card.wait_for(state="detached")
            assert await pg.evaluate(HELD) == "plugin-approval"
            await pg.keyboard.press("Enter")
            await card.wait_for()
        await pg.locator("[data-beside]").wait_for(state="detached")
        assert await pg.evaluate(HELD) == "plugin-approval"
        await pg.keyboard.press("Enter")
        await card.get_by_role("button", name="Deny", exact=True).press("Enter")
        await row.wait_for(state="detached")
        assert await pg.evaluate(HELD) == after, (await pg.evaluate(HELD), after)
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def card_waits(browser, base):
    """While the card is read nothing says so and nothing moves when it comes; sent, all of it is locked; what failed is told as anywhere."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=choice")
    try:
        await hold_hub(pg)
        row, card = pg.locator(CARD_ROW), pg.locator("[data-approval]")
        session, note = card.get_by_role("button", name="View session here"), card.get_by_role("textbox")
        await pg.evaluate("hub.hold('plugin/approval')")
        await row.click()
        await card.locator("[data-loading] span").first.wait_for()
        early = (await session.bounding_box())["y"]
        assert await card.get_by_role("button", name="Deny").count() == 0 and "Loading" not in await card.inner_text()
        # One that could not be read says so, and is read again on demand with the keyboard still in it.
        await pg.evaluate("hub.go('plugin/approval', 'timed_out')")
        again = card.get_by_role("button", name="Retry", exact=True)
        await again.click()
        await again.wait_for(state="detached")
        assert await pg.evaluate("document.activeElement.matches('[data-approval] [data-card-body]')")
        await note.wait_for()
        assert (await session.bounding_box())["y"] == early
        # A press that is refused gives everything back, with the reason and what is behind it.
        send = card.get_by_role("button", name="Invite", exact=True)
        await pg.evaluate("hub.hold('plugin/answer')")
        await send.click()
        locked = [send, card.get_by_role("radio").first, card.get_by_role("checkbox").first]
        assert not any([await e.is_enabled() for e in locked]) and not await note.is_editable()
        assert await pg.evaluate(HELD) == "card"
        await pg.evaluate("hub.go('plugin/answer', 'invalid_params')")
        await card.get_by_text("Couldn't send the answer").wait_for()
        assert all([await e.is_enabled() for e in locked]) and await note.is_editable()
        await card.get_by_role("button", name="Details").click()
        await card.get_by_text("invalid_params").wait_for()
        # One whose answer never came stays locked; opened again it can be tried again, with what was written.
        await note.fill("Try Monday")
        await pg.evaluate("hub.hold('plugin/answer')")
        await pg.keyboard.press("Enter")
        await pg.evaluate("hub.go('plugin/answer', 'timed_out')")
        await card.get_by_text("Couldn't confirm the result").wait_for()
        assert not await note.is_editable()
        await pg.keyboard.press("Escape")
        await card.wait_for(state="detached")
        await pg.evaluate("hub.hold('plugin/approval')")
        await row.click()
        await pg.evaluate("hub.go('plugin/approval', 'internal')")
        await card.get_by_text("Couldn't load the details").wait_for()
        await pg.keyboard.press("Escape")
        await row.click()
        await note.wait_for()
        assert await note.is_editable() and await note.input_value() == "Try Monday"
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def card_long(browser, base):
    """Long words in a card's choices and lists wrap where they belong: the tag and a note's words stay whole, the marks line up with the title."""
    pg = await opened(browser, base, "data=demo&module=inbox&lang=en&card=choice", width=1200)
    try:
        await pg.locator(CARD_ROW).click()
        card = pg.locator("[data-approval]")
        await card.get_by_role("textbox").wait_for()
        lines, marks, note = await card.evaluate("""(card) => {
          const lay = (text, words) => { const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
            while (walk.nextNode()) if (walk.currentNode.data === text) { walk.currentNode.data = words; return walk.currentNode; } };
          const tall = (node) => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size; };
          lay('Both free', 'Both are free, but one of them has to leave twenty minutes before the end for the train');
          const label = lay('Friday 14:00', 'Friday 14:00 in the third meeting room, with ten minutes before it for signing in at the door');
          lay('Lee', 'a-very-long-attachment-name-without-any-break-1234567890-abcdefghijklmnopqrstuvwxyz-final-version-of-the-third-review.pdf');
          const left = (e) => e.getBoundingClientRect().left;
          return [[tall(label) > 1, tall(lay('Recommended', 'Recommended'))], [...card.querySelectorAll('input')].map((e) => left(e) - left(card.querySelector('h2'))),
            tall(lay('lee@example.net', 'application/pdf · 23.8 MB'))];
        }""")
        assert lines == [True, 1] and note == 1 and set(marks) == {0}, (lines, marks, note)
    finally:
        await pg.close()


MAIL = "[data-entry=event-mail] [data-row]"
EVENTS = "data=topics&module=inbox&lang=en&card=event"


async def event_opened(browser, base, held=False, height=900):
    """The inbox with the mail's card open: the page, the card and its box. `held`: the sample hub answers when the check says."""
    pg = await opened(browser, base, EVENTS, height=height)
    if held:
        await hold_hub(pg)
    await pg.locator(MAIL).click()
    card = pg.locator("[data-event-card]")
    note = card.get_by_role("textbox")
    await note.wait_for()
    return pg, card, note


async def existing(pg, card, kind):
    """Through both levels of the destination menu to the list of what there is."""
    await card.locator("[data-destination] > button").first.click()
    await pg.get_by_role("menuitem", name=kind, exact=True).hover()
    await pg.get_by_role("menuitem", name="Existing", exact=True).click()
    found = pg.locator("[data-destination-list]")
    await found.get_by_role("menuitem").first.wait_for()
    await still(pg)
    return found


async def event_card(browser, base):
    """A group of events goes to a topic that is looked up; the card stays under the session with that session on it, and nothing left to do."""
    pg, card, note = await event_opened(browser, base)
    try:
        order = await pg.evaluate("[...document.querySelectorAll('[data-entry]')].map((e) => e.dataset.entry)")
        after = order[order.index("event-mail") + 1]
        await card.get_by_role("button", name="1 earlier").click()
        await card.get_by_role("button", name="Could we move delivery to Friday?").click()
        await card.locator(".md", has_text="Could we move delivery to Friday?").wait_for()
        await note.click()
        await pg.keyboard.type("Please check")
        where = card.locator("[data-destination] > button")
        # The list leads nowhere until something in it is picked.
        await existing(pg, card, "Topic")
        await pg.keyboard.press("Escape")
        await pg.locator("[data-destination-list]").wait_for(state="detached")
        assert await where.all_inner_texts() == ["New Session"]
        found = await existing(pg, card, "Topic")
        size = await found.bounding_box()
        await pg.keyboard.type("nothing like it")
        await found.get_by_text("No matching topics").wait_for()
        assert await found.bounding_box() == size
        await pg.keyboard.press("Escape")
        await pg.keyboard.type("expen")
        # Return waits for what was typed last to be found.
        await found.get_by_role("menuitem").nth(1).wait_for(state="detached")
        await found.get_by_role("menuitem", name="Expense reports").wait_for()
        await pg.keyboard.press("Enter")
        await found.wait_for(state="detached")
        await still(pg)
        assert await where.all_inner_texts() == ["Existing Topic", "Expense reports"]
        assert await note.input_value() == "Please check" and await note.evaluate("(e) => e === document.activeElement")
        await pg.keyboard.press("Enter")
        await pg.locator("[data-beside] [data-event-attachment]").nth(1).wait_for()
        assert await pg.locator(MAIL).count() == 0
        assert await pg.evaluate("document.activeElement.closest('[data-beside]') !== null && document.activeElement.matches('textarea')")
        await pg.get_by_role("button", name="Back to card").click()
        await card.get_by_role("button", name="View session here").wait_for()
        assert await card.get_by_role("button", name="Done", exact=True).count() == 0 and await card.get_by_role("button", name="Later", exact=True).count() == 0
        assert await card.get_by_text("Could we move delivery to Friday?").first.is_visible()
        await card.get_by_role("button", name="Close the session at the side").click()
        assert await pg.evaluate(HELD) == after, (await pg.evaluate(HELD), after)
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def event_keys(browser, base):
    """The keyboard passes the box on its way to Later and Done; written in, the box asks where to, keeps that row while its menus are open, and two Returns hand nothing over."""
    pg, card, note = await event_opened(browser, base)
    try:
        send, done = card.get_by_role("button", name="Send", exact=True), card.get_by_role("button", name="Done", exact=True)
        for _ in range(4):
            await pg.keyboard.press("Tab")
        assert await pg.evaluate("document.activeElement.innerText") == "Done" and await send.count() == 0
        # A click puts in what the plugin suggests, selected; left alone it was never written.
        await note.click()
        assert await note.input_value() == "Check the schedule and draft a reply." == await pg.evaluate("getSelection().toString()")
        await pg.keyboard.press("Escape")
        await done.wait_for()
        assert await note.input_value() == "" and await card.is_visible()
        await note.click()
        await note.fill("")
        await pg.keyboard.press("Enter")
        await pg.keyboard.press("Enter")
        await still(pg)
        assert not await pg.evaluate(f"{ST}.log.some((r) => r.action === 'plugin/deliver')")
        await card.locator("[data-destination] > button").click()
        await pg.get_by_role("menuitem", name="Topic", exact=True).hover()
        await pg.get_by_role("menuitem", name="New", exact=True).click()
        await pg.get_by_role("menu").first.wait_for(state="detached")
        await still(pg)
        assert await card.locator("[data-destination] > button").all_inner_texts() == ["New Topic"]
        # What was written stays with the card, as on a request's.
        await pg.keyboard.type("Ask for Monday")
        await pg.keyboard.press("Escape")
        assert await card.is_visible() and await send.is_visible()
        await pg.keyboard.press("Escape")
        await card.wait_for(state="detached")
        assert await pg.evaluate(HELD) == "event-mail"
        await pg.keyboard.press("Enter")
        await note.wait_for()
        assert await note.input_value() == "Ask for Monday" and await card.locator("[data-destination] > button").inner_text() == "New Topic"
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def event_waits(browser, base):
    """An event on its way is locked in place; refused it can go again as a new request, unanswered only as the same one."""
    pg, card, note = await event_opened(browser, base, held=True)
    try:
        send = card.get_by_role("button", name="Send", exact=True)
        requests = f"{ST}.log.filter((r) => r.action === 'plugin/deliver').map((r) => r.sent)"
        await note.click()
        await pg.keyboard.type("Ask for Monday")
        place = await note.bounding_box()
        for error, said in (("internal", "Couldn't hand it over"), ("timed_out", "Couldn't confirm it was handed over")):
            await pg.evaluate("hub.hold('plugin/deliver')")
            await send.click()
            assert not await send.is_enabled() and not await note.is_editable() and not await card.locator("[data-destination] > button").is_enabled()
            assert await note.bounding_box() == place
            await pg.evaluate("(error) => hub.go('plugin/deliver', error)", error)
            await card.get_by_text(said).wait_for()
            assert await send.is_enabled() and await note.input_value() == "Ask for Monday" and await note.evaluate("(e) => e === document.activeElement")
        await send.click()
        await pg.locator("[data-beside] [data-event-attachment]").first.wait_for()
        first, second, third = await pg.evaluate(requests)
        assert first["request_id"] != second["request_id"] and second == third, (first, second, third)
        assert third["entry"] == "event-mail" and third["through"] == "event-0" and "events" not in third and "version" not in third, third
        # Back on the card they go to another session on the receipt of the first hand-over.
        await pg.get_by_role("button", name="Back to card").click()
        await note.click()
        await pg.keyboard.type("You too")
        await send.click()
        await pg.locator("[data-beside] [data-event-attachment]").nth(1).wait_for()
        *_, last = await pg.evaluate(requests)
        assert last["again"] == third["request_id"] != last["request_id"] and not {"entry", "through", "events"} & last.keys(), last
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


ARRIVES = """async (key) => { const { usePluginSample } = await import('/src/plugins/sample.ts'); usePluginSample.setState((s) => {
  const mail = s.kept.mail, like = mail.events.find((e) => e.key === key);
  return { kept: { ...s.kept, mail: { ...mail, events: [{ ...like, id: 'event-new', title: 'One more thing', body: 'Never mind Friday.', at: '2026-12-05T09:55:00Z' }, ...mail.events] } } };
}); }"""


async def event_arrives(browser, base):
    """One more of the thread comes while its card is open: the card stays as it is, and Done takes only what it showed."""
    pg, card, note = await event_opened(browser, base)
    try:
        said = card.locator("[data-card-body]")
        before, row = await said.inner_text(), pg.locator("[data-entry=event-mail]")
        await pg.evaluate(ARRIVES, "thread-1")
        await row.get_by_text("One more thing").wait_for()
        assert await said.inner_text() == before and "3" in await row.inner_text()
        await card.get_by_role("button", name="Done", exact=True).click()
        await card.wait_for(state="detached")
        log = f"{ST}.log.filter((r) => r.action === 'inbox/done').map((r) => [r.entry, r.through])"
        assert await pg.evaluate(log) == [["event-mail", "event-0"]]
        # What came later waits on the same row, alone; what was done can be taken back.
        assert "One more thing" in await row.inner_text() and "3" not in await row.inner_text() and await row.get_attribute("data-moved") is None
        gone = pg.locator("[data-moved]")
        assert "Re: Confirm the delivery date" in await gone.inner_text()
        await gone.get_by_role("button", name="Undo").click()
        await gone.wait_for(state="detached")
        assert await pg.locator("[data-entry]", has_text="Re: Confirm the delivery date").count() == 1
        await row.click()
        await said.get_by_text("Never mind Friday.").wait_for()
        assert await card.get_by_role("button", name="earlier").count() == 0
        assert not pg.errors, pg.errors
    finally:
        await pg.close()
    # Handed over while one more came: that one waits on the row, with a card of its own.
    pg, card, note = await event_opened(browser, base)
    try:
        await pg.evaluate(ARRIVES, "thread-1")
        await note.click()
        await pg.keyboard.type("Look at both")
        await pg.keyboard.press("Enter")
        await pg.locator("[data-beside] [data-event-attachment]").nth(1).wait_for()
        await pg.get_by_role("button", name="Back to card").click()
        await card.get_by_role("button", name="View session here").wait_for()
        await pg.locator("[data-entry=event-mail] [data-row]").click()
        await card.get_by_text("Never mind Friday.").wait_for()
        assert await card.get_by_role("button", name="Done", exact=True).is_visible() and await card.get_by_role("button", name="View session here").count() == 0
        assert await note.input_value() == ""
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def event_search(browser, base):
    """While the hub looks, what it found before stands and Return picks none of it; an answer that comes late is dropped."""
    pg, card, note = await event_opened(browser, base, held=True)
    try:
        await note.click()
        found = await existing(pg, card, "Session")
        hits = found.get_by_role("menuitem")
        before = await hits.all_inner_texts()
        assert len(before) > 8, before
        await pg.evaluate("hub.hold('targets:w')")
        await pg.evaluate("hub.hold('targets:webhook')")
        await pg.keyboard.type("w")
        await pg.wait_for_function("hub.held['targets:w'].asked")
        await pg.keyboard.type("ebhook")
        await pg.wait_for_function("hub.held['targets:webhook'].asked")
        await pg.keyboard.press("Enter")
        assert await hits.all_inner_texts() == before
        await pg.evaluate("hub.go('targets:webhook')")
        await pg.wait_for_function("document.querySelectorAll('[data-destination-list] [role=menuitem]').length === 1")
        now = await hits.all_inner_texts()
        await pg.evaluate("hub.go('targets:w')")
        await still(pg)
        assert await hits.all_inner_texts() == now and "webhook" in now[0].lower()
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def event_earlier(browser, base):
    """Twelve earlier events come ten at a time; on the shorter last page the arrows are where they were pressed."""
    pg = await opened(browser, base, EVENTS)
    try:
        await pg.locator("[data-entry]", has_text="Nightly build #412").locator("[data-row]").click()
        card = pg.locator("[data-event-card]")
        await card.get_by_role("button", name="12 earlier").click()
        await card.get_by_text("1–10 / 12").wait_for()
        await still(pg)
        more = card.get_by_role("button", name="Next Page")
        place = await more.bounding_box()
        await more.click()
        await card.get_by_text("11–12 / 12").wait_for()
        assert await more.bounding_box() == place and await more.evaluate("(e) => e === document.activeElement")
        assert await card.locator("ul[data-paged] > li").count() == 2
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


CASES = {
    "D309": ("attachment preview preserves the pending card, scroll, choices and revision", card_attachment),
    "D308": ("a card's earlier events come ten at a time, and the arrows stay where they were pressed on the last page", event_earlier),
    "D305": ("one more event of a thread while its card is open: the card does not move, Done leaves the new one on the row, and Undo brings the rest back", event_arrives),
    "D301": ("long words in a plugin card's choices and lists: the tag and the note stay whole, the marks line up with the title", card_long),
    "D299": ("a plugin card that is read, sent, refused or unanswered: nothing moves, what was sent is locked, and the reason stands in it", card_waits),
    "D298": ("the keyboard goes along with a plugin card: into it, into its session and back, to its row, and to the next row once it is answered", card_focus),
    "D297": ("in a plugin card Esc closes the menu, then leaves the box, then closes the card; Return in the box returns the request", card_keys),
    "D296": ("the session opened from a card lies over it: Back finds it where it was scrolled, × stays where it is and closes both", card_covered),
    "D295": ("a plugin request's card opens again as it was left, and only spaces are no revision", card_draft),
    "D304": ("sessions and topics are looked up on the hub: what was found stands until the next answer, late ones are dropped, the list keeps its size", event_search),
    "D303": ("an event on its way is locked, says why it did not go, and goes again under its own request only when nobody knows", event_waits),
    "D302": ("an event's box is passed by Tab, asks where to once written in, and two Returns hand nothing over", event_keys),
    "D292": ("grouped events go to a topic that is looked up, and the card under the session has that session on it", event_card),
    "D291": ("card choices and revisions survive a session visit, unknown blocks cannot be approved",card_choices),
    "D290": ("a plugin request opens with full text and sends one decision to its own hub", plugin_approval),
    "D270": ("the inbox by type and tab: a topic's rows behind its number, one type alone, the domain filter with what waits elsewhere, and one number on the rail for every domain", page),
    "D271": ("ticking off and putting off: counts change at once, the row stays for Undo and goes by itself; what an agent waits for cannot be ticked off; only a green dot once nothing waits", moving),
    "D272": ("an entry opens its session beside the list, which stays; answered it leaves by itself; Esc, Back, ⌘3 and the way to the topic", beside),
    "D273": ("the inbox and its drawer share the window down to 852, below that the drawer covers the list; nothing overflows with the worst data", widths),
}
