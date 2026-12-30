"""Topic homes, repository lists and the requests from the browser preview (topics §4)."""

from harness import ST, open_desktop, still
from session_rows import KEYS, SHOWN, row
from topics import TOPICS, menu, opened, shot, topic_menu


async def requests(pg, action):
    return await pg.evaluate("action => window.coveDebug.log().filter(x => x.action === action)", action)


async def once(pg, action):
    calls = await requests(pg, action)
    assert len(calls) == 1, calls
    return calls[0]


async def change(pg, body):
    await pg.evaluate("""async () => {
        const {useStore} = await import('/src/store.ts');
        const snap = structuredClone(useStore.getState().snap);
        const topic = snap.topics.find(t => t.id === 't-export');
        """ + body + """
        useStore.setState({snap});
        if (window.coveDebug.state().snap !== snap) throw new Error("preview store was reloaded");
    }""")
    await still(pg)


async def add(pg):
    await pg.get_by_role("button", name="添加仓库").click()
    await still(pg)


async def starting(browser, base):
    pg = await opened(browser, base, 1100, 750)
    try:
        fresh = pg.get_by_role("button", name="新话题")
        await fresh.click()
        await add(pg)
        await pg.get_by_role("menuitem", name="导入项目…").first.click()
        await still(pg)
        folder = pg.locator("[data-folder-browser]")
        await folder.locator("[data-browse-entry='~/code']").click()
        await pg.keyboard.press("ArrowRight")
        await folder.locator("[data-browse-entry='~/code/homelab']").click()
        await shot(pg, "import")
        await pg.keyboard.press("Enter")
        await still(pg)
        assert await pg.locator("[data-repo=homelab]").count() == 1
        assert [x["path"] for x in await requests(pg, "import_project")] == ["~/code/homelab"]
        await pg.keyboard.press("Escape")
        await still(pg)
        await change(pg, "snap.domains.find(d => d.id === 'studio').topicRepos = {max: 2, noteMax: 3};")
        await fresh.click()
        await pg.get_by_label("话题名").fill("联调")
        await add(pg)
        await pg.get_by_role("menuitem", name="homelab").click()
        await pg.get_by_role("menuitem", name="lantern").first.click()
        await still(pg)
        await shot(pg, "choose")
        harbor = pg.get_by_role("menuitem", name="harbor").first
        assert await harbor.is_disabled()
        for item in await pg.get_by_role("menuitem", name="导入项目…").all():
            assert await item.is_disabled()
        lantern = pg.get_by_role("menuitem", name="lantern").first
        await lantern.click()
        assert await harbor.is_enabled()
        await lantern.click()
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.locator("[data-repo]").count() == 2
        assert await pg.locator("[data-repo=lantern] [title='MacBook Pro']").evaluate("e => e.firstElementChild.clientWidth >= e.firstElementChild.scrollWidth")
        await shot(pg, "new")
        await pg.get_by_role("button", name="下一步").click()
        await still(pg)
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["Mac mini"]
        await shot(pg, "next")
        box = pg.locator("main textarea")
        await box.fill("联调接口")
        await box.press("Enter")
        await still(pg)
        start = await once(pg, "topic/start")
        assert "place" not in start and start["name"] == "联调" and start["repos"] == [
            {"device": "mini", "workspace": "~%2Fcode%2Fhomelab"}, {"device": "mbp", "workspace": "lantern"}
        ], start
        main = await pg.evaluate(f"{ST}.snap.sessions.find(s => s.id === {ST}.snap.topics.at(-1).main)")
        assert main["repo"] == "联调" and not main["branch"] and main["home_topic"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def editing(browser, base):
    pg = await opened(browser, base, 1152, 750)
    try:
        await change(pg, "snap.domains.find(d => d.id === topic.domain).topicRepos = {max: 2, noteMax: 3};")
        await pg.locator("[data-topic=t-export]").click(button="right")
        await still(pg)
        items = await pg.get_by_role("menuitem").all_inner_texts()
        assert items[items.index("重命名") + 1] == "仓库", items
        await shot(pg, "menu")
        await menu(pg, "仓库")
        note = pg.locator("[data-repo=harbor] input")
        await note.fill("看📁")
        await note.press("x")
        assert await note.input_value() == "看📁"
        await note.fill(" 看接口 ")
        await note.press("x")
        assert (await note.input_value()).strip() == "看接口"
        await pg.locator("[data-repo=lantern] button").click()
        await shot(pg, "edit")
        await pg.get_by_role("button", name="完成").click()
        await still(pg)
        assert await requests(pg, "topic/repos") == [{"action": "topic/repos", "topic": "t-export", "version": 1,
                                                       "repos": [{"device": "mini", "workspace": "harbor", "note": "看接口"}]}]
        assert await pg.evaluate(f"{ST}.snap.topics.find(t => t.id === 't-export').repos[0].note") == "看接口"
        await pg.get_by_role("button", name="新话题").click()
        await pg.get_by_role("button", name="已有会话").click()
        await pg.get_by_role("menuitem", name="梳理 webhook 签名校验").click()
        await add(pg)
        await pg.get_by_role("menuitem", name="harbor").first.click()
        await pg.keyboard.press("Escape")
        await still(pg)
        await shot(pg, "existing")
        await pg.get_by_role("button", name="创建话题").click()
        await still(pg)
        [create] = await requests(pg, "topic/create")
        assert create["repos"] == [{"device": "mini", "workspace": "harbor"}], create
        topic = await pg.evaluate(f"{ST}.snap.topics.at(-1)")
        assert topic["main"] == create["session"]
        await topic_menu(pg, topic["id"], "仓库")
        await pg.get_by_role("button", name="主仓库").click()
        await still(pg)
        home = topic["home"]
        listing = (await requests(pg, "fs/list"))[-1]
        assert (listing["session"], listing["path"]) == (home["files"], home["path"]), listing
        await shot(pg, "home")
        panel_text = await pg.locator("[data-file-panel]").text_content()
        assert topic["name"] in panel_text, panel_text
        await pg.locator("[data-path$='/progress.md']").first.click()
        await still(pg)
        read = (await requests(pg, "fs/read"))[-1]
        assert (read["session"], read["path"]) == (home["files"], home["path"] + "/progress.md"), read
        panel_text = await pg.locator("[data-file-panel]").text_content()
        assert all(title in panel_text for title in ["进行中", "等用户定", "已完成"]), panel_text
        await shot(pg, "files")
        await pg.set_viewport_size({"width": 1560, "height": 900})
        await still(pg)
        files = pg.get_by_role("button", name="文件", exact=True)
        assert await files.get_attribute("aria-pressed") == "false"
        await files.click()
        await still(pg)
        assert await files.get_attribute("aria-pressed") == "true"
        assert (await requests(pg, "fs/list"))[-1]["session"] == create["session"]
        await topic_menu(pg, topic["id"], "仓库")
        await pg.get_by_role("button", name="主仓库").click()
        await still(pg)
        await pg.keyboard.press("Meta+Alt+KeyB")
        await still(pg)
        assert (await requests(pg, "fs/list"))[-1]["session"] == create["session"]
        assert await files.get_attribute("aria-pressed") == "true"
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def replacing(browser, base):
    pg = await opened(browser, base, 1200, 750)
    try:
        await topic_menu(pg, "t-export", "重命名")
        await pg.keyboard.type("导出")
        await pg.keyboard.press("Enter")
        await still(pg)
        main = await pg.evaluate(f"{ST}.snap.sessions.find(s => s.id === 'm01')")
        assert main["repo"] == "导出" and not main["branch"], main
        await topic_menu(pg, "t-export", "换主会话")
        await pg.locator("main").get_by_label("设备").click()
        await pg.get_by_role("menuitem", name="MacBook Pro").click()
        await still(pg)
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["MacBook Pro"]
        await shot(pg, "swap")
        await change(pg, "snap.machines.find(m => m.id === 'mini').status = 'offline';")
        assert "主仓库所在的设备无法连接" in await pg.locator("main").inner_text()
        assert await pg.locator("main").get_by_role("button", name="发送").is_disabled()
        await shot(pg, "away")
        assert not await requests(pg, "topic/replace")
        await change(pg, "delete snap.machines.find(m => m.id === 'mini').status;")
        await pg.locator("main textarea").press("Enter")
        await still(pg)
        swap = await once(pg, "topic/replace")
        assert "place" not in swap and swap["machine"] == "mbp" and swap["replaces"] == "m01", swap
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def limits(browser, base):
    pg = await open_desktop(browser, base, TOPICS + "&theme=light", 420, 600)
    pg.set_default_timeout(5000)
    try:
        await change(pg, """snap.projects = []; topic.repos = []; topic.home.ready = false;
            snap.machines.find(m => m.id === 'mini').status = 'offline';""")
        await topic_menu(pg, "t-export", "仓库")
        assert await pg.get_by_role("button", name="主仓库").is_disabled()
        assert "尚未创建" in await pg.get_by_role("dialog").inner_text()
        await add(pg)
        assert await pg.get_by_role("menuitem", name="导入项目…").first.is_disabled()
        await shot(pg, "zero")
        await pg.keyboard.press("Escape")
        await pg.get_by_role("button", name="完成").click()
        await change(pg, """const long = 'folder-name-'.repeat(16);
            topic.repos = Array.from({length:20}, (_, i) => ({device:'mini', workspace:String(i), name:long+i,
                path:'~/test/'+long+'/'+i, removed:i===0, note:'测试备注'.repeat(15)}));
            snap.machines.find(m => m.id === 'mini').name = long;""")
        await topic_menu(pg, "t-export", "仓库")
        rows = pg.locator("[data-repos]")
        assert "已移除" in await rows.inner_text()
        assert await rows.evaluate("r => r.scrollHeight > r.clientHeight && r.scrollWidth <= r.clientWidth")
        assert await pg.get_by_role("dialog").evaluate("r => r.scrollHeight <= r.clientHeight")
        await still(pg)
        await shot(pg, "twenty")
        await pg.locator("[data-repo] button").first.click()
        await pg.locator("[data-repo] input").last.fill("最后一个")
        await still(pg)
        await shot(pg, "twenty-bottom")
        await pg.get_by_role("button", name="完成").click()
        await still(pg)
        [save] = await requests(pg, "topic/repos")
        assert len(save["repos"]) == 19 and save["repos"][-1]["note"] == "最后一个"
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def closed(browser, base):
    pg = await open_desktop(browser, base, TOPICS + "&lang=en&theme=light", 1440, 830)
    pg.set_default_timeout(5000)
    try:
        await pg.evaluate(f"{ST}.close('m02')")
        await still(pg)
        await topic_menu(pg, "t-plugins", "Repositories")
        await pg.get_by_role("button", name="Main Repository").wait_for()
        await still(pg)
        await shot(pg, "closed")
        await pg.get_by_role("button", name="Main Repository").click()
        await still(pg)
        home = await pg.evaluate(f"{ST}.snap.topics.find(t=>t.id==='t-plugins').home")
        assert (await requests(pg, "fs/list"))[-1]["session"] == home["files"]
        await pg.locator("[data-file-panel] [data-path$='/progress.md']").wait_for()
        await shot(pg, "closed-files")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def picker(browser, base):
    pg = await open_desktop(browser, base, TOPICS + "&theme=dark", 420, 600)
    pg.set_default_timeout(5000)
    try:
        await change(pg, """const long = 'unusually-long-name-'.repeat(10);
            snap.machines.find(m=>m.id==='mini').name = long;
            snap.projects = Array.from({length:20}, (_,i)=>({machine:'mini', name:long+i, id:'p'+i, path:'~/Documents/'+long+i}));""")
        await pg.get_by_role("button", name="新话题").click()
        await add(pg)
        popup = pg.get_by_role("menu")
        await shot(pg, "long-menu")
        bounds = await popup.bounding_box()
        assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= 420, bounds
        choices = pg.get_by_role("menuitem", name="unusually-long-name")
        for i in range(20):
            await choices.nth(i).click()
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.locator("[data-repo]").count() == 20
        await shot(pg, "long-list")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def previous(browser, base):
    pg = await opened(browser, base, 1200, 700)
    try:
        # A cached topic can still have its home after reconnecting to a hub without the limit.
        await topic_menu(pg, "t-export", "仓库")
        await pg.get_by_role("button", name="主仓库").click()
        await still(pg)
        assert await pg.locator("[data-file-panel]").count() == 1
        await change(pg, "for (const d of snap.domains) delete d.topicRepos;")
        assert not await pg.locator("[data-file-panel]").count()
        assert await pg.evaluate("""async () => {
            const { fileTarget, sampleRoot } = await import('/src/files/home.ts');
            const snap = window.coveDebug.state().snap;
            const id = snap.topics.find(t => t.id === 't-export').home.files;
            return !fileTarget(snap, id) && !sampleRoot(snap, {}, id);
        }""")
        await pg.locator("[data-topic=t-plugins]").click(button="right")
        await still(pg)
        assert "仓库" not in await pg.get_by_role("menuitem").all_inner_texts()
        await menu(pg, "换主会话")
        assert await pg.locator("main [data-target-row] button").count() == 2
        await pg.locator("main textarea").press("Enter")
        await still(pg)
        replaced = await pg.evaluate(f"{ST}.snap.topics.find(t => t.id === 't-plugins')")
        assert "home" not in replaced and "repos" not in replaced
        swap = await once(pg, "topic/replace")
        assert swap["place"]["repo"] and "repos" not in swap, swap
        await pg.get_by_role("button", name="新话题").click()
        await still(pg)
        assert not await pg.locator("[data-repos]").count()
        await pg.get_by_role("button", name="下一步").click()
        await still(pg)
        assert await pg.locator("main [data-target-row] button").count() == 2
        await shot(pg, "legacy")
        box = pg.locator("main textarea")
        await box.fill("旧版")
        await box.press("Enter")
        await still(pg)
        start = await once(pg, "topic/start")
        assert start["place"]["repo"] and "repos" not in start, start
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def first_topic(browser, base):
    pg = await open_desktop(browser, base, "data=empty&module=topics")
    pg.set_default_timeout(5000)
    try:
        assert not await pg.evaluate(f"{ST}.snap.topics")
        await pg.locator("main").get_by_role("button", name="新话题").click()
        await still(pg)
        assert await pg.get_by_role("button", name="添加仓库").count() == 1
        await shot(pg, "first-topic")
        await pg.get_by_role("button", name="下一步").click()
        await still(pg)
        assert await pg.locator("main [data-target-row] button").count() == 1
        box = pg.locator("main textarea")
        await box.fill("首个话题")
        await box.press("Enter")
        await still(pg)
        start = await once(pg, "topic/start")
        assert start["repos"] == [] and "place" not in start, start
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def long_names(browser, base):
    pg = await open_desktop(browser, base, TOPICS + "&theme=dark", 420, 600)
    pg.set_default_timeout(5000)
    try:
        await change(pg, "snap.machines.find(m => m.id === 'mini').name = 'unusually-long-name-'.repeat(10);")
        await pg.get_by_role("button", name="新话题").click()
        await pg.get_by_label("话题名").fill("ReleaseVersion" * 7)
        await pg.get_by_role("button", name="下一步").click()
        await still(pg)
        await shot(pg, "long-title")
        sizes = await pg.locator("[data-hero], [data-target-row]").evaluate_all(
            "es => es.map(e => [e.clientWidth, e.scrollWidth, Math.ceil(e.getBoundingClientRect().right)])")
        assert len(sizes) == 2 and all(w >= sw and right <= 420 for w, sw, right in sizes), sizes
        await pg.get_by_label("设备", exact=True).click()
        await still(pg)
        bounds = await pg.get_by_role("menu").bounding_box()
        assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= 420, bounds
        await shot(pg, "long-device")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def home_search(browser, base):
    pg = await open_desktop(browser, base, "data=topics&module=sessions", 1152, 750)
    pg.set_default_timeout(5000)
    try:
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('账单导出')")
        await still(pg)
        keys = await pg.evaluate(KEYS)
        assert "s:m01" in keys and "topics" not in keys, keys
        assert await row(pg, "s:m01").locator(".row-note").inner_text() == "账单导出"
        await shot(pg, "search-home")
        await row(pg, "s:m01").click()
        await still(pg)
        assert await pg.evaluate(SHOWN) == ["sessions", "m01"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def dissolved(browser, base):
    pg = await opened(browser, base, 1152, 850)
    try:
        await topic_menu(pg, "t-export", "解散话题")
        await pg.get_by_role("alertdialog").get_by_role("button", name="只解散").click()
        await still(pg)
        [action] = await requests(pg, "topic/dissolve")
        assert action["topic"] == "t-export" and not action["close_sessions"], action
        await pg.locator('.rail-item[title="会话"]').click()
        await still(pg)
        main = await pg.evaluate(f"{ST}.snap.sessions.find(s => s.id === 'm01')")
        assert main.get("home_topic") == "t-export" and "topic" not in main, main
        group = row(pg, "g:mini/home-t-export")
        assert (await group.inner_text()).strip() == "账单导出"
        assert not await group.locator("[data-row-actions]").count()
        await shot(pg, "dissolved")
        await row(pg, "s:m01").click()
        await still(pg)
        assert await pg.evaluate(SHOWN) == ["sessions", "m01"]
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def kept_domain(browser, base):
    pg = await opened(browser, base, 1152, 750)
    try:
        await pg.get_by_role("button", name="新话题").click()
        await add(pg)
        await pg.get_by_role("menuitem", name="harbor").first.click()
        await pg.keyboard.press("Escape")
        await still(pg)
        await pg.get_by_role("button", name="下一步").click()
        await still(pg)
        box = pg.locator("main textarea")
        await box.fill("联调接口")
        await pg.evaluate(f"{ST}.setScope('lab')")
        await still(pg)
        assert await box.input_value() == "联调接口"
        assert "联调接口" in await pg.locator("[data-hero]").inner_text()
        await box.press("Enter")
        await still(pg)
        start = await once(pg, "topic/start")
        assert start["machine"] == "mini" and start["repos"] == [{"device": "mini", "workspace": "harbor"}], start
        assert await pg.evaluate(f"{ST}.snap.topics.at(-1).domain") == "studio"
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


async def interrupted_import(browser, base):
    pg = await opened(browser, base, 1100, 750)
    try:
        await pg.get_by_role("button", name="新话题").click()
        await add(pg)
        await pg.get_by_role("menuitem", name="导入项目…").first.click()
        await still(pg)
        assert await pg.locator("[data-folder-browser]").count() == 1
        await change(pg, "snap.machines.find(m => m.id === 'mini').status = 'offline';")
        assert not await pg.locator("[data-folder-browser]").count()
        await change(pg, "delete snap.machines.find(m => m.id === 'mini').status;")
        assert not await pg.locator("[data-folder-browser]").count()
        assert not await requests(pg, "import_project")
        assert not pg.errors, pg.errors
    finally:
        await pg.context.close()


CASES = {
    "D287": ("a folder browser dismissed by disconnection stays closed on reconnect", interrupted_import),
    "D284": ("a search finds and opens the main session under its named home", home_search),
    "D285": ("dissolving keeps the session under the home name without project actions", dissolved),
    "D286": ("changing the list filter preserves a new topic's domain, repositories and draft", kept_domain),
    "D275": ("import from the topic form, cancel, then select two projects and start on a device without a directory", starting),
    "D276": ("save a topic list and use the separate home file target of a topic made from an existing session", editing),
    "D277": ("rename the home, change devices for a replacement, and block sending while its source is offline", replacing),
    "D278": ("pending home, no projects and twenty long repository rows in a narrow window", limits),
    "D279": ("the home of an existing session is accessible even after that session closes", closed),
    "D280": ("twenty project choices with long names fit the narrow new-topic page", picker),
    "D281": ("without the advertised limit even a cached home leaves the menu and both place pickers unchanged", previous),
    "D282": ("the device, its menu, and an unbroken topic name fit the narrow start page", long_names),
    "D283": ("a hub advertising repositories offers them on its very first topic", first_topic),
}
