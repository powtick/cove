"""Interaction regressions of the desktop plugins module (modules §6), called by regress.py. The evidence is the sample mode's action log and the page, never waiting on fixed durations.

Run alone: python3 design/checks/plugins.py (it starts the server itself, see harness.py).
"""

import asyncio
import json

from harness import ST, desktop_server, hold_hub, open_desktop, still
from playwright.async_api import async_playwright, expect

LOG = f"{ST}.log.map((r) => [r.action, r.domain ?? null, r.plugin ?? null])"


async def open_plugins(browser, base, query="", width=1280):
    p = await open_desktop(browser, base, f"module=plugins{query}", width)
    p.set_default_timeout(5000)
    await still(p)
    return p


def domain(p, name):
    return p.locator(f"[data-plugin-domain={name}]")


async def install(browser, base):
    """Installing from a library goes on to signing in; every request goes once, to that domain."""
    p = await open_plugins(browser, base)
    try:
        studio = domain(p, "studio")
        await studio.get_by_role("button", name="安装 Telegram").click()
        dialog = p.get_by_role("dialog")
        await expect(dialog).to_contain_text("api.telegram.org")
        await expect(dialog).to_contain_text("保存的密钥")
        await dialog.get_by_role("button", name="安装", exact=True).click()
        fields = dialog.get_by_role("textbox")
        await fields.first.fill("cove_bot")
        await dialog.locator("input[type=password]").fill("wrong")
        await dialog.get_by_role("button", name="登录", exact=True).click()
        # A refused answer brings the same step back with its reason.
        await expect(dialog.get_by_role("alert")).to_be_visible()
        await dialog.get_by_role("textbox").first.fill("cove_bot")
        await dialog.locator("input[type=password]").fill("right")
        await p.keyboard.press("Enter")
        await expect(dialog).to_contain_text("已连接")
        await dialog.get_by_role("button", name="完成").click()
        await still(p)
        await expect(p.locator("main h1")).to_have_text("Telegram")
        await expect(p.locator("main header p")).to_have_text("工坊 · cove_bot")
        me = "studio-telegram"
        log = await p.evaluate(LOG)
        assert log == [["plugin/install", "studio", None], ["plugin/login_start", "studio", me], ["plugin/login_answer", "studio", me], ["plugin/login_answer", "studio", me]], log
        # Installed, it has left the library's section; another domain's list is as it was.
        await p.keyboard.press("Escape")
        await still(p)
        assert await studio.get_by_role("button", name="安装 Telegram").count() == 0
        assert await domain(p, "lab").get_by_role("button", name="Telegram", exact=True).count() == 0
        assert not p.errors, p.errors
    finally:
        await p.close()


async def trouble(browser, base):
    """An expired sign-in is said once on its row, with the button that mends it, and lights the rail."""
    p = await open_plugins(browser, base)
    try:
        lab = domain(p, "lab")
        dot = p.locator("nav[aria-label=模块] button[title=插件] .rail-dot")
        await expect(lab).to_contain_text("登录已过期，2 天未收到事件")
        assert await dot.get_attribute("data-attention") == "error"
        await lab.get_by_role("button", name="重新登录").click()
        dialog = p.get_by_role("dialog")
        await dialog.get_by_role("textbox").first.fill("tidepool")
        await dialog.locator("input[type=password]").fill("right")
        await p.keyboard.press("Enter")
        await expect(dialog).to_contain_text("已连接")
        await p.keyboard.press("Escape")
        await still(p)
        await expect(lab).not_to_contain_text("登录已过期")
        assert await dot.count() == 0
        # “Update” updates; the button goes with the newer version.
        update = domain(p, "studio").get_by_role("button", name="更新", exact=True)
        await update.click()
        # This version asks for more: it says so and waits.
        await expect(dialog).to_contain_text("eu.sentry.io")
        await expect(dialog).to_contain_text("标为已解决")
        assert "plugin/upgrade" not in json.dumps(await p.evaluate(LOG))
        await dialog.get_by_role("button", name="更新", exact=True).click()
        await expect(update).to_have_count(0)
        # Removing is asked once, with what goes along; Cancel sends nothing.
        github = domain(p, "studio").locator("li", has=p.get_by_role("button", name="GitHub", exact=True))
        for answer, left in (("取消", 1), ("移除", 0)):
            await github.hover()
            await github.get_by_role("button", name="更多").click()
            await p.get_by_role("menuitem", name="移除").click()
            box = p.get_by_role("alertdialog")
            await expect(box).to_contain_text("收到的事件")
            await box.get_by_role("button", name=answer, exact=True).click()
            await still(p)
            assert await domain(p, "studio").get_by_role("button", name="GitHub", exact=True).count() == left, answer
        # One that saved something keeps it, unless the person takes the other way out.
        lark = domain(p, "studio").locator("li", has=p.get_by_role("button", name="飞书", exact=True))
        await lark.hover()
        await lark.get_by_role("button", name="更多").click()
        await p.get_by_role("menuitem", name="移除").click()
        await expect(box).to_contain_text("它保存的数据会留下")
        await box.get_by_role("button", name="连同数据移除", exact=True).click()
        await expect(lark).to_have_count(0)
        log = [entry[0] for entry in await p.evaluate(LOG)]
        assert log == ["plugin/login_start", "plugin/login_answer", "plugin/upgrade", "plugin/remove", "plugin/remove"], log
        assert await p.evaluate(f"{ST}.log.slice(-2).map((r) => r.delete_data === true)") == [False, True]
        assert not p.errors, p.errors
    finally:
        await p.close()


async def page(browser, base):
    """Events open in place a page at a time; a tool that writes asks before it runs."""
    p = await open_plugins(browser, base)
    try:
        await domain(p, "studio").get_by_role("button", name="GitHub", exact=True).click()
        await p.get_by_role("button", name="请求我评审", exact=True).click()
        events = p.get_by_role("region", name="事件")
        await expect(events.locator("time")).to_have_count(6)
        await expect(events.get_by_role("button",name="下一页")).to_have_count(0)
        tools = p.get_by_role("region", name="工具")
        for name in ("搜索代码、Issue 和 PR", "发表评论"):
            await tools.get_by_role("button", name=name, exact=True).click()
            await tools.get_by_role("button", name="试用").click()
            box = p.get_by_role("alertdialog")
            if name == "发表评论":
                await expect(box).to_contain_text("真的执行")
                await box.get_by_role("button", name="试用").click()
            await expect(tools.get_by_role("region", name="结果")).to_be_visible()
        calls = [entry for entry in await p.evaluate(LOG) if entry[0] == "plugin/call_tool"]
        assert len(calls) == 2, calls
        # Esc goes back to the home page; ⌘\\ folds nothing here.
        await p.locator("main h1").click()
        await p.keyboard.press("Escape")
        await still(p)
        await expect(p.locator("main h1")).to_have_text("插件")
        assert not p.errors, p.errors
    finally:
        await p.close()


async def widths(browser, base):
    """Two columns while there is room, one in the one-column layout; nothing runs out of the window."""
    seen = {}
    for width in (1280, 760, 400):
        p = await open_plugins(browser, base, "&data=worst", width)
        try:
            seen[width] = await p.evaluate("""() => {
              const list = document.querySelector('[data-plugin-domain] ul');
              const main = document.querySelector('[data-module=plugins] .overflow-y-auto');
              return [new Set([...list.children].map((e) => Math.round(e.getBoundingClientRect().left))).size, main.scrollWidth <= main.clientWidth];
            }""")
        finally:
            await p.close()
    assert seen == {1280: [2, True], 760: [2, True], 400: [1, True]}, json.dumps(seen)


async def filtered(browser, base):
    """The domain filter narrows the page to one domain and closes the page of one it hides; the rail's dot counts every domain."""
    p = await open_plugins(browser, base)
    try:
        scope = f"{ST}.setScope"
        dot = p.locator("nav[aria-label=模块] button[title=插件] .rail-dot")
        await p.evaluate(f"{scope}('studio')")
        await still(p)
        assert await p.locator("[data-plugin-domain]").count() == 1
        # The expired sign-in is the hidden domain's.
        assert await dot.get_attribute("data-attention") == "error"
        await domain(p, "studio").get_by_role("button", name="GitHub", exact=True).click()
        await expect(p.locator("main h1")).to_have_text("GitHub")
        await p.evaluate(f"{scope}(null)")
        await still(p)
        await expect(p.locator("main h1")).to_have_text("GitHub")
        await p.evaluate(f"{scope}('lab')")
        await still(p)
        await expect(p.locator("main h1")).to_have_text("插件")
        assert await p.locator("[data-plugin-domain]").count() == 1
        assert await p.evaluate(LOG) == []
        assert not p.errors, p.errors
    finally:
        await p.close()


async def back(browser, base):
    """Back from a plugin the list is where it was left, with the keyboard on that row; pressed with the mouse it shows nothing it did not before."""
    p = await open_plugins(browser, base)
    try:
        await p.set_viewport_size({"width": 1280, "height": 320})
        rows = p.locator("[data-plugin-row]")
        listed = "[...document.querySelectorAll('[data-plugin-row]')].map((row) => row.getBoundingClientRect().top)"
        held = "document.activeElement.closest('[data-plugin-row]')?.dataset.pluginRow ?? null"
        last = rows.last.get_by_role("button").first
        await last.scroll_into_view_if_needed()
        before, name = await p.evaluate(listed), await rows.last.get_attribute("data-plugin-row")
        assert before[0] < 0, "the list has to scroll for this"
        for leave in ("Escape", None):
            await last.click()
            await expect(rows).to_have_count(0)
            if leave:
                await p.keyboard.press(leave)
            else:
                await p.get_by_role("navigation", name="插件").get_by_role("button", name="插件", exact=True).click()
            await expect(rows.last).to_be_visible()
            assert await p.evaluate(listed) == before and await p.evaluate(held) == name
        # The row before is right there for the keyboard, past its menu, and an installed one's menu does not stay when the pointer left.
        await p.keyboard.press("Shift+Tab")
        await p.keyboard.press("Shift+Tab")
        await p.keyboard.press("Enter")
        await expect(rows).to_have_count(0)
        await p.keyboard.press("Escape")
        await expect(rows.last).to_be_visible()
        mail = domain(p, "studio").locator("[data-plugin-row^='plugin:']").filter(has=p.get_by_role("button", name="更多"))
        await mail.first.get_by_role("button").first.click()
        await expect(rows).to_have_count(0)
        await p.get_by_role("navigation", name="插件").get_by_role("button", name="插件", exact=True).click()
        await p.mouse.move(700, 5)
        await expect(mail.first.get_by_role("button", name="更多").locator("xpath=ancestor::span[1]")).to_have_css("opacity", "0")
        assert not p.errors, p.errors
    finally:
        await p.close()


async def open_events(browser, base, held=False):
    """The mail's page with its one kind of events open. `held`: the sample hub answers when the check says."""
    p = await open_plugins(browser, base, "&data=topics&lang=en&card=event", 1400)
    if held:
        await hold_hub(p)
    await domain(p, "studio").get_by_role("button", name="Mail", exact=True).click()
    region = p.get_by_role("region", name="Events")
    await region.get_by_role("button", name="New mail", exact=True).click()
    await expect(region.locator("[data-entry]")).to_have_count(10)
    return p, region


async def event_history(browser, base):
    """The events a page at a time: the columns and the pager stay, the keyboard stays on ›, and what arrives moves no older page."""
    p, region = await open_events(browser, base)
    try:
        rows, more = region.locator("[data-entry]"), region.get_by_role("button", name="Next Page")
        columns = "[...document.querySelectorAll('[data-entry]')].map((e) => [...e.children].slice(2).map((c) => Math.round(c.getBoundingClientRect().left)).join())"
        first = set(await p.evaluate(columns))
        place = await more.bounding_box()
        await more.click()
        await more.click()
        await expect(region).to_contain_text("21–27 / 27")
        await expect(rows).to_have_count(7)
        assert first == set(await p.evaluate(columns)) and len(first) == 1, first
        assert await more.bounding_box() == place
        assert await more.get_attribute("aria-disabled") == "true" and await more.evaluate("(e) => e === document.activeElement")
        await p.keyboard.press("Enter")
        titles = await rows.all_text_contents()
        await region.get_by_role("button", name="Send Test Event").click()
        await expect(region).to_contain_text("21–27 / 28")
        assert titles == await rows.all_text_contents()
        # Its card and its session open next to it; another module and back leaves it as it was.
        await rows.nth(3).locator("[data-row]").click(position={"x": 20, "y": 10})
        await p.locator("[data-event-card]").wait_for()
        await p.keyboard.press("Escape")
        assert await rows.nth(3).locator("[data-row]").evaluate("(e) => e === document.activeElement")
        await rows.nth(3).locator(".event-state button").click()
        await p.locator("[data-beside]").wait_for()
        await p.get_by_role("button", name="Close the session at the side").click()
        await p.locator("nav button[aria-label^=Inbox]").first.click()
        # The test is one more of the thread that waits already.
        await expect(p.locator("[data-entry=event-mail]")).to_contain_text("3")
        await p.locator("nav button[aria-label^=Plugins]").first.click()
        await expect(region).to_contain_text("21–27 / 28")
        assert titles == await rows.all_text_contents()
        assert not p.errors, p.errors
    finally:
        await p.close()


async def event_pages(browser, base):
    """While the next page is on its way the old one stands, and it stands where that page could not be read."""
    p, region = await open_events(browser, base, held=True)
    try:
        rows, more = region.locator("[data-entry]"), region.get_by_role("button", name="Next Page")
        titles, place = await rows.all_text_contents(), await more.bounding_box()
        for error in ("timed_out", None):
            await p.evaluate("hub.hold('plugin/events')")
            await more.click()
            await p.wait_for_function("hub.held['plugin/events'].asked")
            await still(p)
            assert await rows.all_text_contents() == titles and await more.bounding_box() == place
            await expect(region).to_contain_text("1–10 / 27")
            await p.evaluate("(error) => hub.go('plugin/events', error)", error)
            if error:
                await region.get_by_role("status").wait_for()
                assert await rows.all_text_contents() == titles and await more.bounding_box() == place
        await expect(region).to_contain_text("11–20 / 27")
        await expect(region.get_by_role("status")).to_have_count(0)
        assert await more.evaluate("(e) => e === document.activeElement") and await more.bounding_box() == place
        assert not p.errors, p.errors
    finally:
        await p.close()


async def event_rule(browser, base):
    """Put in Inbox moves at once and locks nothing, the last press counts, and the sources come and go only with the hub's answer."""
    p, region = await open_events(browser, base, held=True)
    try:
        toggle, folder = region.get_by_role("switch", name="Put in Inbox"), region.get_by_role("button", name="Folder")
        await folder.click()
        await p.get_by_role("menuitem", name="Billing", exact=True).click()
        await p.get_by_role("menuitem", name="Inbox", exact=True).click()
        await p.keyboard.press("Escape")
        await expect(folder).to_contain_text("Billing, Inbox")
        sent = f"{ST}.log.filter((r) => r.action === 'plugin/update').length"
        before = await p.evaluate(sent)
        # Off and refused: it is on again, and says why under its row.
        await p.evaluate("hub.hold('plugin/update')")
        await toggle.click()
        await expect(toggle).not_to_be_checked()
        await expect(folder).to_be_visible()
        await p.evaluate("hub.go('plugin/update', 'timed_out')")
        await expect(toggle).to_be_checked()
        await region.get_by_text("Couldn't").wait_for()
        # Off for good.
        await toggle.click()
        await expect(folder).to_have_count(0)
        await expect(region.get_by_text("Couldn't")).to_have_count(0)
        # On and refused: the sources never showed.
        await p.evaluate("""() => { window.shown = false; new MutationObserver(() => { if (document.querySelector('[aria-label=Folder]')) window.shown = true; }).observe(document.body, { childList: true, subtree: true }); }""")
        await p.evaluate("hub.hold('plugin/update')")
        await toggle.click()
        await expect(toggle).to_be_checked()
        await p.evaluate("hub.go('plugin/update', 'timed_out')")
        await expect(toggle).not_to_be_checked()
        assert not await p.evaluate("window.shown")
        # Three presses while the first is on its way: only the last one follows it.
        now = await p.evaluate(sent)
        assert now == before + 3, (before, now)
        await p.evaluate("hub.hold('plugin/update')")
        for _ in range(3):
            await toggle.click()
        await expect(toggle).to_be_checked()
        await p.evaluate("hub.go('plugin/update')")
        await folder.wait_for()
        await expect(toggle).to_be_checked()
        assert await p.evaluate(sent) == now + 2
        assert not p.errors, p.errors
    finally:
        await p.close()


async def event_automation(browser, base):
    """An automation from a plugin's page: its event in one row with two levels, and a topic picked straight from the list of them."""
    p = await open_plugins(browser, base, "&data=topics&lang=en&card=event")
    try:
        await domain(p, "studio").get_by_role("button", name="Mail", exact=True).click()
        await p.get_by_role("button", name="New mail", exact=True).click()
        await p.get_by_role("button", name="New Automation", exact=True).click()
        editor = p.get_by_role("main", name="New Automation")
        await expect(editor.locator("[data-attached-event]")).to_contain_text("New mail")
        await expect(editor.locator("textarea")).to_have_value("Check the schedule and draft a reply.")
        await expect(editor).to_contain_text("Mail · New mail")
        await editor.locator('[aria-label="Agent"]').click()
        await p.get_by_role("menuitem").first.wait_for()
        await expect(p.get_by_role("menuitem", name="Terminal", exact=True)).to_have_count(0)
        await p.keyboard.press("Escape")
        # Another plugin's event takes the place of this one; more of the same plugin join it, and one always stays.
        event = editor.get_by_role("button", name="Event", exact=True)
        await event.click()
        await p.get_by_role("menuitem", name="GitHub").hover()
        await p.get_by_role("menuitem", name="CI failed", exact=True).wait_for()
        kinds = p.get_by_role("menu").last.get_by_role("menuitem")
        names = await kinds.all_inner_texts()
        for kind in (0, 1, 0, 1):
            await kinds.nth(kind).click()
        await p.keyboard.press("Escape")
        await p.keyboard.press("Escape")
        await expect(event).to_have_text(names[1])
        # What the first one suggested went with it.
        await expect(editor.locator("textarea")).to_have_value("")
        await event.click()
        await p.get_by_role("menuitem", name="Mail").hover()
        await p.get_by_role("menuitem", name="New mail", exact=True).click()
        await p.keyboard.press("Escape")
        await p.keyboard.press("Escape")
        await expect(event).to_have_text("New mail")
        await expect(editor.locator("textarea")).to_have_value("Check the schedule and draft a reply.")
        where = editor.locator("[data-destination] > button")
        await where.click()
        await p.get_by_role("menuitem", name="Topic", exact=True).click()
        found = p.locator("[data-destination-list=topic]")
        await found.get_by_role("menuitem").first.wait_for()
        await p.keyboard.press("Escape")
        await found.wait_for(state="detached")
        await expect(where).to_have_text("A new session each time")
        await where.click()
        await p.get_by_role("menuitem", name="Topic", exact=True).click()
        await found.get_by_role("menuitem").first.click()
        await expect(where.first).to_have_text("Existing Topic")
        await still(p)
        assert await where.first.evaluate("(e) => e === document.activeElement")
        await editor.get_by_role("button", name="Create", exact=True).click()
        row = p.locator("[data-task-row]").filter(has_text="Mail · New mail")
        await expect(row).to_contain_text("Mail · New mail")
        await expect(row.locator("[data-run=next]")).to_have_count(0)
        await expect(p.get_by_role("button", name="Session", exact=True)).to_contain_text("Existing Topic")
        assert not p.errors, p.errors
    finally:
        await p.close()


async def account_status(browser, base, failed):
    mode = "failed" if failed else "empty"
    p = await open_plugins(browser, base, "&data=topics&lang=zh&card=event&accounts=" + mode)
    try:
        studio = domain(p, "studio")
        mail = studio.get_by_role("button", name="邮箱", exact=True)
        row = studio.locator("li").filter(has=p.get_by_role("button", name="邮箱", exact=True))
        await expect(row.locator(".text-err" if failed else ".text-text2").filter(
            has_text="停止运行" if failed else "未登录")).to_be_visible()
        await mail.click()
        await expect(p.locator("[data-account]")).to_have_count(0)
        await expect(p.get_by_role("button", name="添加账号")).to_be_visible()
        if failed:
            await expect(p.get_by_role("status")).to_contain_text("Connection refused")
            await expect(p.get_by_role("button", name="重启", exact=True)).to_be_visible()
        else:
            await expect(p.get_by_role("button", name="登录", exact=True)).to_have_count(0)
        assert not p.errors, p.errors
    finally:
        await p.close()


async def account_columns(p, filtered):
    await still(p)
    history = p.locator(".event-history")
    cells = await history.locator("li").evaluate_all("""rows => rows.map(row => [...row.children]
        .filter(c => c.tagName !== "BUTTON" && getComputedStyle(c).display !== "none")
        .map(c => { const r = c.getBoundingClientRect(); return [r.left, r.right, r.width, c.title] }))""")
    assert cells
    for columns in cells:
        assert columns[0][2] >= 168, columns
        assert all(a[1] <= b[0] for a, b in zip(columns, columns[1:])), columns
        if filtered:
            assert not any("@" in col[3] for col in columns), columns
    if not filtered and (await history.bounding_box())["width"] > 752:
        assert any("@" in col[3] for col in cells[0]), cells[0]


async def open_accounts(browser, base):
    p = await open_plugins(browser, base, "&data=topics&lang=zh&card=event&accounts=three", 1400)
    await hold_hub(p)
    await domain(p, "studio").get_by_role("button", name="邮箱", exact=True).click()
    await p.get_by_role("button", name="收到新邮件", exact=True).click()
    await expect(p.locator(".event-history li")).to_have_count(10)
    return p


async def account_breakpoints(p, filtered):
    """Check both sides of each breakpoint, including a title that shrank all the way to zero."""
    sizes = await p.locator(".event-history").evaluate("""list => {
        const saved = list.style.width, row = list.querySelector("li")
        const title = row.querySelector(":scope > span")
        const near = [264, 448, 568, 632, 752].flatMap(w => [w - 0.5, w])
        const widths = [168, ...near].map(w => {
            list.style.width = w + "px"
            const shown = [".event-origin", ".event-state", ".event-account", "time"]
                .map(sel => !!row.querySelector(sel)?.offsetWidth)
            return [w, title.getBoundingClientRect().width, shown]
        })
        list.style.width = saved
        return widths
    }""")
    for width, title, visible in sizes:
        assert title >= 168, (width, title, visible)
        assert visible == [width >= (568 if filtered else 752), width >= (448 if filtered else 632),
                           not filtered and width >= 448, width >= 264], (width, visible)


async def account_layout(browser, base):
    p = await open_accounts(browser, base)
    try:
        await account_columns(p, False)
        await account_breakpoints(p, False)
        await p.locator(".event-history [data-row]").first.click(position={"x": 16, "y": 10})
        await p.locator("[data-event-card]").wait_for()
        for width in (1320, 1120, 900):
            await p.set_viewport_size({"width": width, "height": 820})
            await account_columns(p, False)
        await p.keyboard.press("Escape")
        await p.locator("[data-event-card]").wait_for(state="detached")
        await account_columns(p, False)
        assert not p.errors, p.errors
    finally:
        await p.close()


async def account_form(browser, base):
    p = await open_accounts(browser, base)
    try:
        await p.get_by_role("button", name="新建自动化", exact=True).click()
        editor = p.get_by_role("main", name="新建自动化")
        await editor.get_by_role("button", name="文件夹", exact=True).wait_for()
        await still(p)
        async def position(name):
            return await editor.get_by_role("button", name=name, exact=True).evaluate("""el => {
                const label = el.parentElement.firstElementChild
                return [label.getBoundingClientRect().left, el.getBoundingClientRect().right,
                        getComputedStyle(label).fontSize, getComputedStyle(label).color]
            }""")
        account, folder = await position("账号"), await position("文件夹")
        assert account == folder, (account, folder)
        assert not p.errors, p.errors
    finally:
        await p.close()


async def account_refresh(browser, base):
    """An arrival during the switch refreshes the new account, even before its first read returns."""
    p = await open_accounts(browser, base)
    try:
        choose = p.locator("[data-filter] button")
        await p.evaluate("hub.hold('plugin/events')")
        await choose.click()
        await p.get_by_role("menuitem", name="team@example.net").last.click()
        await p.wait_for_function("hub.held['plugin/events'].asked")
        # Let the refresh overtake the user's read.
        await p.evaluate("hub.pending = hub.held['plugin/events']; delete hub.held['plugin/events']")
        await p.get_by_role("button", name="发送测试事件", exact=True).click()
        await p.get_by_role("menuitem", name="lin@example.com").last.click()
        await expect(choose).to_contain_text("team@example.net")
        await p.evaluate("hub.pending.resolve()")
        await still(p)
        await expect(choose).to_contain_text("team@example.net")
        await expect(p.get_by_text("1–10 / 12", exact=True)).to_be_visible()
        inputs = await p.locator(".event-history [data-entry]").evaluate_all("rows => rows.map(r => r.dataset.entry)")
        assert inputs == [f"account-event-{i * 3}" for i in range(10)], inputs
        assert not p.errors, p.errors
    finally:
        await p.close()


async def account_filter(browser, base):
    p = await open_accounts(browser, base)
    try:
        history = p.locator(".event-history")
        rows = history.locator("li")
        before = await rows.all_text_contents()
        choose = p.locator("[data-filter] button")
        folder = p.get_by_role("button", name="文件夹", exact=True)
        for error in ("timed_out", None):
            await p.evaluate("hub.hold('plugin/events')")
            await choose.click()
            await p.get_by_role("menuitem", name="team@example.net").last.click()
            await p.wait_for_function("hub.held['plugin/events'].asked")
            await still(p)
            assert before == await rows.all_text_contents()
            await expect(folder).to_be_visible()
            await expect(choose).to_contain_text("全部")
            await p.evaluate("(error) => hub.go('plugin/events', error)", error)
            if error:
                await p.get_by_role("status").first.wait_for()
                await expect(choose).to_contain_text("全部")
                assert await rows.all_text_contents() == before
                # A later arrival still refreshes the account on screen after a failed switch.
                await p.get_by_role("button", name="发送测试事件", exact=True).click()
                await p.get_by_role("menuitem", name="lin@example.com").last.click()
                await expect(p.get_by_text("1–10 / 37", exact=True)).to_be_visible()
                await expect(choose).to_contain_text("全部")
                before = await rows.all_text_contents()
        await expect(choose).to_contain_text("team@example.net")
        await expect(p.get_by_text("1–10 / 12", exact=True)).to_be_visible()
        await account_columns(p, True)
        await account_breakpoints(p, True)
        await history.locator("[data-row]").first.click(position={"x": 16, "y": 10})
        await p.locator("[data-event-card]").wait_for()
        await p.set_viewport_size({"width": 1120, "height": 820})
        await account_columns(p, True)
        await p.keyboard.press("Escape")
        await p.locator("[data-event-card]").wait_for(state="detached")
        await p.get_by_role("button", name="下一页").click()
        await expect(rows).to_have_count(2)
        await p.locator("nav button[aria-label^=收件箱]").first.click()
        await p.locator("nav button[aria-label^=插件]").first.click()
        await expect(choose).to_contain_text("team@example.net")
        await expect(p.get_by_text("11–12 / 12", exact=True)).to_be_visible()
        await account_columns(p, True)
        assert not p.errors, p.errors
    finally:
        await p.close()


async def accounts(browser, base):
    """An installation keeps its status, account controls and filtered history at every width."""
    await account_layout(browser, base)
    await account_form(browser, base)
    await account_filter(browser, base)
    await account_refresh(browser, base)
    for failed in (True, False):
        await account_status(browser, base, failed)
    for mode in ("one", "three"):
        p = await open_plugins(browser, base, "&data=topics&lang=zh&card=event&accounts=" + mode)
        try:
            studio = domain(p, "studio")
            await expect(studio).to_contain_text("lin@example.com" if mode == "one" else "3 个账号，1 个登录已失效")
            await studio.get_by_role("button", name="邮箱", exact=True).click()
            rows = p.locator("[data-account]")
            await expect(rows).to_have_count(1 if mode == "one" else 3)
            if mode == "one":
                await p.get_by_role("button", name="添加账号").click()
                form = p.locator("[data-form=login]")
                await form.locator("input").first.fill("another@example.net")
                await form.locator("input[type=password]").fill("sample")
                await form.get_by_role("button", name="登录", exact=True).click()
                await expect(rows).to_have_count(2)
                await expect(rows.last).to_contain_text("another@example.net")
                assert "plugin/install" not in str(await p.evaluate(LOG))
                continue
            await expect(rows.nth(1)).to_contain_text("重新登录")
            await p.get_by_role("button", name="收到新邮件", exact=True).click()
            await p.locator("[data-filter] button").click()
            await p.get_by_role("menuitem", name="team@example.net").last.click()
            history = p.locator(".event-history")
            await expect(history.locator("li")).to_have_count(10)
            await expect(history).not_to_contain_text("lin@example.com")
            await expect(p.get_by_text("1–10 / 12", exact=True)).to_be_visible()
            await p.get_by_role("button", name="文件夹", exact=True).click()
            for name in ("lin@example.com", "sales@example.org", "team@example.net"):
                await expect(p.get_by_role("menu").last).to_contain_text(name)
            await p.keyboard.press("Escape")
            await rows.first.get_by_role("button", name="更多").click()
            await p.get_by_role("menuitem", name="退出并移除").click()
            await p.get_by_role("button", name="退出并移除", exact=True).click()
            await expect(rows).to_have_count(2)
            await expect(rows.first).to_contain_text("sales@example.org")
            assert not p.errors, p.errors
        finally:
            await p.close()


CASES = {
    "D312": ("one installation manages sign-in, removal, grouped sources and filtered event counts across accounts", accounts),
    "D294": ("the plugin opens a prefilled event automation: its events in one two-level row, saved to the topic that was picked", event_automation),
    "D307": ("Put in Inbox moves at once, the last press counts, and the sources row waits for the hub", event_rule),
    "D306": ("the next page of a plugin's events: the old one stands until it is there or could not be read, with the keyboard still on ›", event_pages),
    "D293": ("a plugin's events keep their columns, page and place: on arrival, from page to page, and from another module", event_history),
    "D240": ("installing a plugin says what it may do, signs in, takes a refused answer back to its step, and asks each thing of that domain once", install),
    "D241": ("an expired sign-in shows on its row and the rail until signed in again; Update and Remove go once, Cancel sends nothing", trouble),
    "D242": ("a plugin's events open a short list, a tool that writes asks before running, Esc goes back", page),
    "D243": ("the plugins' columns follow the window's width without horizontal scrolling", widths),
    "D244": ("the domain filter narrows the plugins, closes a hidden domain's page and leaves the rail's dot", filtered),
    "D300": ("back from a plugin's page the list is scrolled where it was, with the keyboard on that plugin's row", back),
}


async def main():
    with desktop_server() as url:
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            for number, (title, check) in CASES.items():
                await check(browser, url)
                print("PASS", number, title)
            await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
