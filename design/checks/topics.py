"""The topics page (design/topics.md): the list and the dispatch tree, two sessions side by side, making and changing a topic, and the relation graph."""

import os

from harness import ST, open_desktop, settled, still
from row_contrast import check
from send import FADE

TOPICS = "data=topics&module=topics"
# A topic's name and its number, without its domain's logo.
ROWS = "[...document.querySelectorAll('[data-topic]')].map((e) => e.innerText.trim().split('\\n').slice(1))"
TREE = "[...document.querySelectorAll('.topic-tree [data-session]')].map((e) => [e.dataset.session, Number(getComputedStyle(e.closest('.topic-branch')).getPropertyValue('--depth')), !!e.querySelector('[aria-current]')])"
PANES = "[...document.querySelectorAll('[data-pane]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.pane, Math.round(r.left), Math.round(r.width)]; })"
# How far the number of waiting sessions is from the middle of its disc, across and down.
CENTER = """[...document.querySelectorAll('.topic-waits')].map((e) => { const b = e.getBoundingClientRect(), r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect();
    return [t.left + t.width / 2 - b.left - b.width / 2, t.top + t.height / 2 - b.top - b.height / 2]; })"""
SHOTS = os.environ.get("SHOTS")


# The graph's dots are moved frame by frame, not by an animation the browser knows of.
AT_REST = "() => !document.querySelector('.graph[data-moving]')"


async def shot(pg, name):
    if SHOTS:
        await pg.screenshot(path=f"{SHOTS}/{name}.png")


async def tree(pg, session):
    await pg.click(f".topic-tree [data-session={session}] button[data-row]")
    await still(pg)


async def menu(pg, name):
    await pg.get_by_role("menuitem", name=name, exact=True).click()
    await still(pg)


async def topic_menu(pg, topic, name):
    await pg.locator(f'[data-topic="{topic}"]').click(button="right")
    await menu(pg, name)


async def rename_topic(pg, topic, name):
    await topic_menu(pg, topic, "重命名")
    # The field comes once the menu has closed: what is typed before that is lost.
    await pg.wait_for_selector(f'[data-topic="{topic}"] input:focus')
    await pg.keyboard.type(name)
    await pg.keyboard.press("Enter")


async def opened(browser, base, width=1440, height=900):
    pg = await open_desktop(browser, base, TOPICS, width, height)
    pg.set_default_timeout(10_000)
    return pg


async def side_by_side(browser, base):
    pg = await opened(browser, base)
    try:
        assert await pg.evaluate("[...document.querySelectorAll('.rail-item')].slice(0, 6).map((e) => e.title)") == ["话题", "会话", "收件箱", "自动化", "插件", "设备"]
        # A topic says how many of its sessions wait; one with nothing open is folded away.
        rows = await pg.evaluate(ROWS)
        assert rows == [["账单导出", "1"], ["插件系统", "1"], ["长列表性能", "1"]], rows
        # Theirs and the inbox's on the rail.
        off = await pg.evaluate(CENTER)
        assert len(off) == 4 and all(abs(d) <= 0.5 for at in off for d in at), f"a number off its disc's middle: {off}"
        await pg.get_by_role("button", name="已结束 1").click()
        assert await pg.locator("[data-topic=t-deps]").count() == 1

        # Who sent out whom, in the order they were opened, whatever their state.
        assert await pg.evaluate(TREE) == [["m01", 0, False], ["s04", 1, False], ["s05", 2, False], ["r01", 2, False], ["s01", 1, False]]
        assert await pg.evaluate(PANES) == [["m01", 316, 1124]]
        await pg.get_by_role("button", name="已关闭 2").click()
        assert await pg.locator(".topic-tree [data-session=c02]").count() == 1

        # Another session opens next to the main one with all a session has, and the main one stays in the middle.
        await tree(pg, "s01")
        assert await pg.locator(".topic-tree [aria-current=true]").count() == 1
        assert await pg.locator(".topic-tree [data-session=s01].bg-sel.rounded-row [aria-current=true]").count() == 1
        assert await pg.evaluate(PANES) == [["m01", 316, 562], ["s01", 879, 561]], await pg.evaluate(PANES)
        assert await pg.locator("main textarea").count() == 1 and await pg.locator("[data-beside] textarea").count() >= 1
        await pg.click("[data-beside] [aria-label=终端]")
        await settled(pg)
        assert await pg.evaluate(f"{ST}.topicViews['t-export']") == {"face": "chat", "beside": {"id": "s01", "face": "terminal"}}
        await pg.click("[data-beside] [aria-label=对话]")
        await shot(pg, "drawer")

        # Files open inside the pane they belong to: never a third column.
        await pg.click("[data-beside] [aria-label=文件]")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01", "s01"] and (await pg.evaluate(PANES))[0][2] == 562
        await shot(pg, "drawer-files")
        await pg.click("[data-beside] [aria-label=返回]")
        await still(pg)

        # The drawer stays with its topic; Esc and Back close it, Forward opens it again; the main session's row too.
        await pg.click("[data-topic=t-lists] button")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s08"]
        await pg.click("[data-topic=t-export] button")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01", "s01"]
        await pg.evaluate("document.activeElement?.blur()")
        await pg.keyboard.press("Escape")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01"]
        await pg.keyboard.press("Meta+BracketRight")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01", "s01"], "forward opens it again"
        await tree(pg, "m01")
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01"]
        assert await pg.locator(".topic-tree .bg-sel, .topic-tree [aria-current]").count() == 0

        # Closing the one at the side leaves the topic as it was.
        await tree(pg, "r01")
        await pg.evaluate(f"{ST}.close('r01')")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m01"]

        # The idle main keeps its colour and the child in the same checkout repeats its place.
        await pg.click("[data-topic=t-plugins] button")
        await still(pg)
        main = pg.locator(".topic-tree [data-session=m02]")
        title = main.locator('[id$="-name"]')
        assert await title.inner_text() == "主对话"
        assert await main.locator(".mark").evaluate("e => getComputedStyle(e).opacity") == "1"
        assert await title.evaluate("e => getComputedStyle(e).color === getComputedStyle(e.closest('.topic-session').querySelector('.mark')).color")
        assert await pg.locator(".topic-tree .bg-sel, .topic-tree [aria-current]").count() == 0
        place_label = pg.locator('.topic-tree [data-session=s06] .text-caption')
        await check(place_label, "text3")
        await pg.locator(".topic-tree [data-session=s06]").hover()
        await check(place_label, "text2")
        await tree(pg, "s06")
        await pg.mouse.move(720, 72)
        await check(place_label, "text2")
        for session, branch in [("m02", "main"), ("s06", "main"), ("s07", "feat/plugin-api")]:
            place = pg.locator(f'.topic-tree [data-session={session}] [id$="-place"]')
            assert await place.text_content() == f"MacBook Pro·lantern·{branch}", await place.text_content()
        await shot(pg, "tree-child")
        await main.click(button="right")
        await menu(pg, "重命名")
        await main.locator("input").fill("Release plan")
        await pg.keyboard.press("Enter")
        await still(pg)
        assert await title.inner_text() == "Release plan"
        assert await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'rename').map(x => [x.session, x.machine, x.title])") == [["m02", "mbp", "Release plan"]]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def widths(browser, base):
    pg = await opened(browser, base, 1440, 800)
    try:
        await tree(pg, "s01")
        edge = await pg.locator("[data-beside] [data-resize-edge]").bounding_box()
        await pg.mouse.move(edge["x"] + edge["width"] / 2, 400)
        await pg.mouse.down()
        await pg.mouse.move(100, 400, steps=4)
        await pg.mouse.up()
        await settled(pg)
        assert await pg.evaluate(PANES) == [["m01", 316, 400], ["s01", 717, 723]], await pg.evaluate(PANES)
        await pg.dblclick("[data-beside] [data-resize-edge]")
        # Two sessions of at least 400 next to the sidebar, down to 1116; below that the sidebar gives way.
        for width, docked in ((1116, True), (1115, False), (900, False)):
            await pg.set_viewport_size({"width": width, "height": 800})
            await still(pg)
            panes = await pg.evaluate(PANES)
            assert (await pg.locator(".topic-tree").count() == 1) == docked, (width, panes)
            assert all(p[2] >= 399 for p in panes) and len(panes) == 2, (width, panes)
            assert panes[0][1] == (316 if docked else 52)
        await pg.click("[aria-label=展开侧栏]")
        await still(pg)
        assert await pg.locator(".sidebar-overlay .topic-tree").count() == 1
        await shot(pg, "called")
        await tree(pg, "s04")
        assert await pg.locator(".topic-tree").count() == 0, "a pick puts it away again"
        # Where two do not fit the drawer covers the main one.
        await pg.set_viewport_size({"width": 800, "height": 800})
        await still(pg)
        assert await pg.locator("[data-beside][data-over]").count() == 1
        await shot(pg, "over")
        await pg.click("[data-beside] [aria-label=关闭侧边的会话]")
        await pg.set_viewport_size({"width": 1115, "height": 800})
        await still(pg)
        assert await pg.locator(".topic-tree").count() == 1, "with the drawer closed the sidebar is back"
        # One page at a time: the list, then the topic's main session.
        await pg.set_viewport_size({"width": 600, "height": 800})
        await still(pg)
        await shot(pg, "narrow")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def reading(browser, base):
    """The drawer reads like a page of its own: at the start of a final answer once, then where it was left (components §6)."""
    pg = await opened(browser, base, 1300, 420)
    view = pg.locator('[data-beside] [data-scroll="conversation"]')
    try:
        # The first code on screen fetches its type, which moves what stands below it by a pixel or two.
        await pg.evaluate("Promise.all([...document.fonts].map((f) => f.load())).then(() => {})")
        await tree(pg, "s04")
        answer = await view.evaluate("""v => {
            const edge = v.getBoundingClientRect().top + parseFloat(getComputedStyle(v).paddingTop);
            return Math.round([...v.querySelectorAll('[data-answer]')].at(-1).getBoundingClientRect().top - edge);
        }""")
        assert abs(answer - FADE) <= 1, answer
        assert await view.evaluate("v => v.scrollHeight - v.scrollTop - v.clientHeight") > 420
        await view.evaluate("v => v.scrollTop = 300")
        await still(pg)
        await tree(pg, "s01")
        await tree(pg, "s04")
        assert abs(await view.evaluate("v => v.scrollTop") - 300) <= 1, await view.evaluate("v => v.scrollTop")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def making(browser, base):
    pg = await opened(browser, base, 1280, 800)
    try:
        # First the name and what leads it, a new session unless another is picked: on to the new-session page, under that name; the message makes the topic.
        fresh = pg.get_by_role("button", name="新话题")
        name = pg.locator("main .title-bar")
        box = pg.locator("main textarea")
        dialog = pg.get_by_role("dialog")
        field = dialog.get_by_label("话题名")
        new = dialog.get_by_role("button", name="新会话")
        onward = dialog.get_by_role("button", name="下一步")

        async def ask(left=""):
            await fresh.click()
            await still(pg)
            assert await dialog.count() == 1 and await field.input_value() == left, "the choice comes first, with nothing in it but what was left"
            assert await new.get_attribute("aria-pressed") == "true" and await onward.is_enabled(), "a new session, and ready to go on"

        async def start(called="", left=""):
            await ask(left)
            await field.fill(called)
            await (field.press("Enter") if called else onward.click())
            await still(pg)
            assert await dialog.count() == 0
            assert await pg.evaluate("document.activeElement.tagName") == "TEXTAREA", "on to the prompt"

        await ask()
        await shot(pg, "form-new")
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await dialog.count() == 0 and await fresh.get_attribute("aria-current") is None, "Esc leaves the page as it was"
        await pg.locator("[data-topic=t-lists] [data-row]").press("Alt+ArrowUp")
        await still(pg)
        await start()
        assert await fresh.get_attribute("aria-current") == "page", "the row of the page on screen"
        assert await name.inner_text() == "新话题" and await name.locator("input").count() == 0, "the name was asked already"
        assert await pg.locator("main").get_by_role("button", name="发送").is_disabled(), "a topic starts with a message"
        await pg.click("main [aria-label=agent]")
        await still(pg)
        assert "终端" not in await pg.evaluate("[...document.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim())")
        await pg.keyboard.press("Escape")
        await box.fill("给导出加上进度条，先写测试")
        assert await name.inner_text() == "给导出加上进度条", "the name it gets when none is given"
        # Left for a topic of another domain and come back to: still there.
        place = await pg.locator("main [data-target-row]").inner_text()
        await pg.click("[data-topic=t-lists] button")
        await still(pg)
        await start()
        assert [await box.input_value(), await pg.locator("main [data-target-row]").inner_text()] == ["给导出加上进度条，先写测试", place]
        # A device of another domain: the page goes there with what was written.
        await pg.locator("main").get_by_label("设备").click()
        await still(pg)
        groups = await pg.evaluate("[...document.querySelectorAll('[role=menu] [role=group]')].map((e) => e.firstElementChild.textContent)")
        assert groups == ["工坊", "实验室"], groups
        await shot(pg, "new-devices")
        await pg.get_by_role("menuitem", name="Mac Studio").click()
        await still(pg)
        assert await box.input_value() == "给导出加上进度条，先写测试"
        assert await pg.evaluate("document.activeElement.tagName") == "TEXTAREA", "back to the prompt"
        # Left and come back to, it is as it was.
        await start("导出进度")
        await shot(pg, "new-named")
        await pg.click("[data-topic=t-plugins] button")
        await still(pg)
        await start("导出进度条", left="导出进度")
        assert [await name.inner_text(), await box.input_value()] == ["导出进度条", "给导出加上进度条，先写测试"]
        assert "Mac Studio" in await pg.locator("main [data-target-row]").inner_text()
        before = await pg.evaluate(f"{ST}.detail")
        await box.press("Enter")
        await still(pg)
        state = await pg.evaluate(f"(() => {{ const s = {ST}; const topic = s.snap.topics.at(-1); return [s.topicPage.id === topic.id, topic.name, topic.domain]; }})()")
        assert state == [True, "导出进度条", "lab"], state
        assert await pg.locator("[data-topic]").first.get_attribute("data-topic") == await pg.evaluate(f"{ST}.topicPage.id")
        assert await pg.evaluate(f"{ST}.detail") == before, "the sessions page stays where it was"
        assert await box.input_value() == "" and "给导出加上进度条" in await pg.locator("main").inner_text()

        # Without a name it takes the first words, and nothing is left of the topic before.
        await start()
        assert [await name.inner_text(), await box.input_value()] == ["新话题", ""]
        await box.fill("整理发布说明；分成三段")
        await box.press("Enter")
        await still(pg)
        assert await pg.evaluate(f"{ST}.snap.topics.at(-1).name") == "整理发布说明"

        # One that is there comes with all it sent out; those of another topic are not offered.
        create = pg.get_by_role("button", name="创建话题")
        await ask()
        await field.fill("签名")
        assert await create.count() == 0, "nothing is made yet while a new session is to lead it"
        main = dialog.get_by_role("button", name="已有会话")
        rows = "[...document.querySelectorAll('[role=menuitem]')].map((e) => e.innerText.split('\\n').map((x) => x.trim()).filter(Boolean))"

        async def offered():
            await main.click()
            await still(pg)
            return await pg.evaluate(rows)

        async def pick(title):
            await offered()
            await pg.get_by_role("menuitem", name=title).click()
            await still(pg)
            assert (await main.inner_text()).split("\n") == ["已有会话", title], "the row says which"
            assert await new.get_attribute("aria-pressed") == "false" and await create.is_enabled() and await onward.count() == 0

        there = await offered()
        titles = [row[0] for row in there]
        assert ["梳理 webhook 签名校验", "连同派出去的 1 个"] in there, there
        taken = await pg.evaluate(f"{ST}.snap.sessions.filter((s) => ['s01', 'm01', 's02'].includes(s.id)).map((s) => s.title)")
        assert len(taken) == 3 and not set(taken) & set(titles), titles
        await shot(pg, "form-menu")
        # The rows stay where they are while the sessions go on.
        last = await pg.evaluate(f"{ST}.snap.sessions.find((s) => s.title === '{titles[-1]}').id")
        await pg.evaluate(f"{ST}.simulate('{last}', 'running')")
        await still(pg)
        assert [row[0] for row in await pg.evaluate(rows)] == titles, "no row moves"
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.locator("[role=dialog]").count() == 1, "Esc closes the menu alone"
        # A name that was written stays, whichever session is picked. Emptied, it is the title of the one picked, until changed.
        webhook, other = "梳理 webhook 签名校验", next(title for title in titles if title != "梳理 webhook 签名校验")
        named = []
        for picked, written in ((webhook, None), (None, ""), (other, None), (webhook, None), (None, "改"), (other, None)):
            await (field.fill(written) if picked is None else pick(picked))
            named.append(await field.input_value())
        assert named == ["签名", "", other, webhook, "改", "改"], named
        # On to a new session after all: a name that was written comes along, the title of one that was picked does not.
        await new.click()
        assert [await dialog.count(), await field.input_value()] == [1, "改"]
        await onward.click()
        await still(pg)
        assert await name.inner_text() == "改"
        await ask()
        await pick(webhook)
        await new.click()
        assert await field.input_value() == ""
        await onward.click()
        await still(pg)
        assert await name.inner_text() == "新话题"
        await ask()
        await pick(webhook)
        await shot(pg, "form-there")
        await field.fill("")
        assert await field.get_attribute("placeholder") == "梳理 webhook 签名校验", "left empty, the session's title"
        await create.click()
        await still(pg)
        assert [row[0] for row in await pg.evaluate(TREE)] == ["s03", "s15"]
        assert await pg.evaluate(f"{ST}.snap.topics.at(-1).name") == "梳理 webhook 签名校验"
        assert await pg.locator("[role=dialog]").count() == 0
        assert await pg.evaluate("document.activeElement.tagName") == "TEXTAREA", "straight into the conversation"

        # The same form on a session, both filled in.
        await pg.evaluate(f"{ST}.openSession('s12')")
        await still(pg)
        await pg.click("main [aria-label=会话菜单]")
        await menu(pg, "设为话题")
        assert await pg.get_by_label("话题名").input_value() == "新手指南第二章"
        await shot(pg, "form-make")
        await pg.keyboard.press("Enter")
        await still(pg)
        assert [row[0] for row in await pg.evaluate(TREE)] == ["s12", "s14"]
        # In the topic the menu no longer offers it, and from the sessions page it leads there.
        await pg.evaluate(f"{ST}.openSession('s14')")
        await still(pg)
        await pg.click("main [aria-label=会话菜单]")
        await menu(pg, "打开话题「新手指南第二章」")
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s12", "s14"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()

    # With no conversation to choose there is still the name to write.
    pg = await open_desktop(browser, base, "data=empty&module=topics")
    try:
        await pg.locator("main").get_by_role("button", name="新话题").click()
        await still(pg)
        dialog = pg.get_by_role("dialog")
        assert await dialog.get_by_role("button", name="已有会话").is_disabled()
        await shot(pg, "form-none-there")
        await dialog.get_by_label("话题名").fill("账单")
        await dialog.get_by_role("button", name="下一步").click()
        await still(pg)
        assert await dialog.count() == 0 and await pg.locator("main .title-bar").inner_text() == "账单"
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def changing(browser, base):
    pg = await opened(browser, base)
    try:
        await rename_topic(pg, "t-export", "导出")
        await still(pg)
        assert (await pg.evaluate(ROWS))[0] == ["导出", "1"]

        # Another main session: the message that hands over is there to be changed; the old one closes and stays in the tree.
        await topic_menu(pg, "t-export", "换主会话")
        text = "接替会话「账单导出：拆任务和验收」（m01），先看它和它派出去的会话做到哪了。"
        assert await pg.locator("main textarea").input_value() == text
        assert await pg.evaluate("[document.activeElement.tagName, document.activeElement.selectionStart]") == ["TEXTAREA", len(text)]
        await pg.click("main [aria-label=agent]")
        await still(pg)
        assert "终端" not in await pg.evaluate("[...document.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim())")
        await pg.keyboard.press("Escape")
        await shot(pg, "replace")
        await pg.click("main [aria-label=返回]")
        await still(pg)
        assert await pg.evaluate(f"{ST}.topicPage") == {"kind": "topic", "id": "t-export"}, "nothing has changed"
        await topic_menu(pg, "t-export", "换主会话")
        await pg.locator("main textarea").press("Enter")
        await still(pg)
        main = await pg.evaluate(f"{ST}.snap.topics.find((x) => x.id === 't-export').main")
        assert main not in ("m01", None) and [p[0] for p in await pg.evaluate(PANES)] == [main]
        assert (await pg.evaluate(TREE))[0][0] == main
        await shot(pg, "replaced")

        # The main session closed: its record, and the two ways on.
        await pg.evaluate(f"{ST}.close('m02')")
        await pg.click("[data-topic=t-plugins] button")
        await still(pg)
        bar = pg.locator("main .bottom-area")
        assert await bar.get_by_role("button").all_inner_texts() == ["换主会话", "恢复会话"], await bar.get_by_role("button").all_inner_texts()
        await shot(pg, "main-closed")
        await bar.get_by_role("button", name="恢复会话").click()
        await still(pg)
        assert await pg.locator("main textarea").count() == 1

        # Dissolving asks first; closing its sessions is a choice of its own.
        await topic_menu(pg, "t-plugins", "解散话题")
        dialog = pg.get_by_role("alertdialog")
        assert "3 个会话还开着，要一起关闭吗？" in await dialog.inner_text()
        await shot(pg, "dissolve")
        await dialog.get_by_role("button", name="取消").click()
        await still(pg)
        await topic_menu(pg, "t-plugins", "解散话题")
        await dialog.get_by_role("button", name="只解散").click()
        await still(pg)
        assert await pg.evaluate(f"{ST}.snap.sessions.filter((x) => ['m02', 's06', 's07'].includes(x.id) && x.topic === undefined).length") == 3
        await topic_menu(pg, "t-lists", "解散话题")
        await dialog.get_by_role("button", name="解散并关闭会话").click()
        await still(pg)
        assert await pg.evaluate(f"{ST}.snap.sessions.some((x) => ['s08', 's10', 's11'].includes(x.id))") is False

        # With no topic left: a button, and the sessions that sent others out.
        await topic_menu(pg, "t-export", "解散话题")
        await dialog.get_by_role("button", name="只解散").click()
        await still(pg)
        await pg.get_by_role("button", name="已结束 1").click()
        await topic_menu(pg, "t-deps", "解散话题")
        assert "里面的会话都已关闭" in await dialog.inner_text(), "nothing is open: there is nothing to close"
        await dialog.get_by_role("button", name="解散话题").click()
        await still(pg)
        offers = await pg.evaluate("[...document.querySelectorAll('main [data-offer]')].map((e) => e.innerText.split('\\n'))")
        assert "还没有话题" in await pg.locator("main").inner_text() and 0 < len(offers) <= 5, offers
        assert await pg.get_by_role("button", name="关系图谱").count() == 0
        await shot(pg, "none")
        await pg.locator("main").get_by_role("button", name="新话题").click()
        await still(pg)
        assert await pg.get_by_role("dialog", name="新话题").count() == 1, "the same choice as from the sidebar"
        await pg.keyboard.press("Escape")
        await still(pg)
        await pg.locator("main [data-offer]").first.click()
        await still(pg)
        assert await pg.get_by_role("dialog", name="设为话题").count() == 1
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def graph(browser, base):
    pg = await opened(browser, base)
    try:
        await pg.get_by_role("button", name="关系图谱").click()
        await still(pg)
        dots = await pg.evaluate("[...document.querySelectorAll('[data-dot]')].map((e) => [e.dataset.dot, e.dataset.state, e.hasAttribute('data-main')])")
        assert len(dots) == 11 and [d[0] for d in dots if d[2]] == ["m01", "m02", "s08"], dots
        assert await pg.locator("[data-line]").count() == 8
        outside = "[...document.querySelectorAll('[data-dot]')].map((e) => e.querySelector('button').getBoundingClientRect()).filter((r) => r.left < 316 || r.right > 1440 || r.top < 48 || r.bottom > 900).length"
        assert await pg.evaluate(outside) == 0, "all of it is in sight"

        # One state alone; the closed ones only when asked for.
        await pg.click(".graph-states button:has([data-attention=error])")
        assert await pg.evaluate("[...document.querySelectorAll('[data-dot]:not([data-dim])')].map((e) => e.dataset.dot)") == ["s05"]
        await pg.click(".graph-states button:has([data-attention=error])")
        await pg.click(".graph-states button:has-text('已关闭')")
        assert await pg.locator("[data-state=closed]").count() == 2
        await pg.wait_for_function(AT_REST)

        # A dot dragged takes what hangs on it along, and is not opened; a click opens it next to the graph.
        where = "(id) => { const r = document.querySelector(`[data-dot=${id}] .graph-disc`).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; }"
        start, kid = await pg.evaluate(where, "s04"), await pg.evaluate(where, "s05")
        await pg.mouse.move(*start)
        await pg.mouse.down()
        await pg.mouse.move(start[0] + 60, start[1] + 40, steps=5)
        await pg.mouse.up()
        await pg.wait_for_function(f"([id, x]) => Math.abs(({where})(id)[0] - x) <= 2", arg=["s05", kid[0] + 60])
        assert await pg.evaluate(f"{ST}.topicViews.graph.beside") is None
        await pg.click("[data-dot=s07] button")
        await still(pg)
        assert await pg.locator("[data-beside=s07]").count() == 1 and await pg.locator("main.graph").count() == 1
        box = await pg.locator("[data-dot=s07] .graph-disc").bounding_box()
        beside = await pg.locator("[data-beside]").bounding_box()
        assert box["x"] + box["width"] < beside["x"], "the drawer does not cover the dot it is about"
        await shot(pg, "graph")

        # The buttons zoom around the middle and bring all of it back; far away only the topics have names.
        for _ in range(3):
            await pg.click("[aria-label=缩小]")
        await pg.wait_for_selector(".graph-world[data-far]", state="attached")
        await shot(pg, "graph-far")
        await pg.click("[aria-label=显示全部]")
        await pg.wait_for_selector(".graph-world:not([data-far])", state="attached")

        # From the drawer to its topic, and a main session's dot leads to it as well.
        await pg.click("[data-beside] [aria-label='打开话题「插件系统」']")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["m02", "s07"]
        await pg.get_by_role("button", name="关系图谱").click()
        await still(pg)
        assert await pg.locator("[data-beside]").count() == 0
        await pg.click("[data-dot=s08] button")
        await still(pg)
        assert [p[0] for p in await pg.evaluate(PANES)] == ["s08"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def topic_order(browser, base):
    pg = await opened(browser, base)
    try:
        ids = "[...document.querySelectorAll('[data-topic]')].map(row => row.dataset.topic)"
        saved = "JSON.parse(localStorage.getItem('cove.navigation.v1'))?.orders.topics"
        current = "[data-topic] [aria-current]"
        initial = ["t-export", "t-plugins", "t-lists"]
        assert await pg.evaluate(ids) == initial
        start = await pg.evaluate("window.coveDebug.log().length")
        chosen = await pg.locator(current).evaluate("el => el.closest('[data-topic]').dataset.topic")
        row = pg.locator("[data-topic=t-lists] [data-row]")
        await row.focus()
        await row.press("Alt+ArrowUp")
        await still(pg)
        assert await pg.evaluate(ids) == ["t-export", "t-lists", "t-plugins"]
        assert await row.evaluate("e => e === document.activeElement")
        await row.press("Alt+ArrowDown")
        await still(pg)
        assert await pg.evaluate(ids) == initial
        for cancel in [True, False]:
            source = await row.bounding_box()
            target = await pg.locator("[data-topic=t-export]").bounding_box()
            x = source["x"] + source["width"] / 2
            await pg.mouse.move(x, source["y"] + source["height"] / 2)
            await pg.mouse.down()
            await pg.mouse.move(x, target["y"] + target["height"] / 3, steps=5)
            await pg.wait_for_selector("[data-lift=only] [data-topic=t-lists]")
            if cancel:
                await pg.keyboard.press("Escape")
            await pg.mouse.up()
            await still(pg)
            assert await pg.evaluate(ids) == (initial if cancel else ["t-lists", "t-export", "t-plugins"])
            assert await pg.locator(current).evaluate("el => el.closest('[data-topic]').dataset.topic") == chosen
        assert await pg.evaluate("window.coveDebug.log().length") == start
        order = await pg.evaluate(saved)
        assert len(order) == 4, order
        await pg.get_by_role("button", name="已结束 1").click()
        ended = pg.locator("[data-topic=t-deps] [data-row]")
        await ended.press("Alt+ArrowUp")
        assert await ended.evaluate("el => !el.closest('[data-slot]')")
        assert await pg.evaluate(saved) == order
        await pg.reload()
        await row.wait_for()
        await still(pg)
        assert await pg.evaluate(ids) == ["t-lists", "t-export", "t-plugins"]
        await shot(pg, "desktop-topics")
    finally:
        await pg.close()


CASES = {
    "D290": ("a live topic reorders by keyboard and drag without opening it, cancels on Esc and keeps its place on reload", topic_order),
    "D250": ("a topic's list, its dispatch tree and two sessions side by side: files stay in their pane, the drawer stays with its topic, Back and Esc close it", side_by_side),
    "D251": ("two sessions share the window from 1116 on, below that the sidebar gives way, and where two do not fit the drawer covers the main one", widths),
    "D252": ("New Topic asks what leads it: a new session, on any domain's device, named by hand or by its first words; or one that is there, chosen from a menu or on its own", making),
    "D253": ("renaming, replacing or losing the main session, dissolving with and without its sessions, and the page with no topics", changing),
    "D254": ("the relation graph shows every topic, lights one state, drags with what hangs on it, and opens a session next to it", graph),
    "D255": ("a finished session opens in the drawer at the start of its final answer once, then where it was left", reading),
}
