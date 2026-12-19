"""Insets are measured from rendered surfaces, including the painted layer of a full-row button."""
from contextlib import asynccontextmanager

from harness import ST, open_desktop, still


@asynccontextmanager
async def scene(browser, base, query, width=1280):
    p = await open_desktop(browser, base, query, width)
    try:
        await still(p)
        yield p
        assert not p.errors, p.errors
    finally:
        await p.close()


async def dismiss_question(browser, base):
    for button, theme in [("跳过", "light"), ("不回答", "dark")]:
        async with scene(browser, base, f"theme={theme}") as p:
            await p.evaluate(f"{ST}.openSession('s10')")
            await still(p)
            card = p.locator(".bottom-area .ask-card")
            await card.locator("input").fill("draft")
            await card.get_by_role("button", name=button, exact=True).click()
            await still(p)
            sent = await p.evaluate("window.coveDebug.log().filter(x => x.action === 'answer')")
            assert sent == [{"action": "answer", "session": "s10", "machine": "studio", "choice": "decline"}], sent
            assert not await card.count()
            assert (await p.locator("main").inner_text()).count("未回答") == 1


async def geometry(control, host, pseudo=None):
    return await control.evaluate("""(el, [selector, pseudo]) => {
        const container = el.parentElement.closest(selector);
        const style = getComputedStyle(el, pseudo);
        const px = value => parseFloat(value) || 0;
        const b = el.getBoundingClientRect(), a = container.getBoundingClientRect();
        const inset = pseudo ? px(style.top) : 0;
        const gap = [b.left-a.left, b.top-a.top, a.right-b.right, a.bottom-b.bottom].map(x => Math.round(x+inset));
        const radius = (s, height) => Math.min(px(s.borderTopLeftRadius), height/2);
        return {gap, inner: radius(style, b.height - 2*inset),
            outer: radius(getComputedStyle(container), a.height),
            height: b.height, fill: style.backgroundColor, shadow: style.boxShadow};
    }""", [host, pseudo])


def corner(g, x, y):
    left, top, right, bottom = g["gap"]
    assert min(g["gap"]) > 0, g
    assert (left if x == "left" else right) == (top if y == "top" else bottom), g
    assert g["inner"] == max(4, g["outer"] - (left if x == "left" else right)), g


async def composer(browser, base):
    for theme in ("light", "dark"):
        for sample, side in (("codex", "left"), ("claude", "right")):
            async with scene(browser, base, f"background={sample}&theme={theme}&still=1") as p:
                entry = p.locator("[data-bg-entry]")
                await entry.hover()
                g = await geometry(entry, ".composer-block")
                corner(g, side, "top")
                assert g["height"] >= 28 and g["fill"] != "rgba(0, 0, 0, 0)", g
                assert await entry.evaluate("""e => e.closest('[data-bg-head]').getBoundingClientRect().bottom
                    - e.getBoundingClientRect().bottom >= 4""")
                for control, edge in (("label", "left"), ("button.size-send", "right")):
                    el = p.locator(".composer-block " + control).first
                    corner(await geometry(el, ".composer-block"), edge, "bottom")
                await entry.click()
                await still(p)
                row = p.locator("[data-bg-row]").first.locator("..")
                assert min((await geometry(row, "[data-bg-pop]"))["gap"]) >= 6

    async with scene(browser, base, "background=claude&theme=light&still=1", width=360) as p:
        entry = p.locator("[data-bg-entry]")
        await entry.hover()
        g = await geometry(entry, ".composer-block")
        corner(g, "right", "top")
        assert g["height"] >= 44 and await p.locator(".composer-block").evaluate("e => e.scrollWidth <= e.clientWidth"), g


async def groups(browser, base):
    for theme in ("light", "dark"):
        async with scene(browser, base, f"module=devices&theme={theme}") as p:
            await p.evaluate(f"{ST}.openDrawer({{kind:'card', role:'hub', id:'mini'}})")
            await still(p)
            first = p.locator("[data-category]").first
            await first.hover()
            g = await geometry(first, ".rounded-card", "::before")
            corner(g, "left", "top")
            assert g["height"] >= 40 and g["fill"] != "rgba(0, 0, 0, 0)", g
            await p.locator('[data-category="models"]').click()
            await still(p)
            last = p.locator('[data-add="model"]').first
            await last.hover()
            g = await geometry(last, ".rounded-card", "::before")
            corner(g, "right", "bottom")
            assert g["gap"][0] == 4 and g["fill"] != "rgba(0, 0, 0, 0)", g
            await last.focus()
            await p.keyboard.press("Tab")
            await p.keyboard.press("Shift+Tab")
            g = await geometry(last, ".rounded-card", "::before")
            assert "inset" in g["shadow"], g


async def tracks(browser, base):
    async def track(el, host):
        g = await geometry(el, host)
        corner(g, "left" if g["gap"][0] < g["gap"][2] else "right", "top")
        assert g["shadow"] != "none" and g["gap"][1] == g["gap"][3], g
        assert await el.evaluate("e => ['clip','hidden'].includes(getComputedStyle(e.parentElement).overflow)")

    async with scene(browser, base, "theme=dark") as p:
        await track(p.locator('[role=radio][aria-checked=true]').first, "[role=radiogroup]")
        await p.get_by_role("radio", name="终端").hover()
        await p.mouse.down()
        try:
            corner(await geometry(p.get_by_role("radio", name="终端"), "[role=radiogroup]"), "right", "bottom")
        finally:
            await p.mouse.up()
    async with scene(browser, base, "module=tasks&theme=light") as p:
        await p.get_by_role("button", name="新建定时任务").first.click()
        await still(p)
        await track(p.locator('[role=radio][aria-checked=true]').first, "[role=radiogroup]")
    async with scene(browser, base, "module=settings") as p:
        await p.evaluate(f"{ST}.openSettings('notifications')")
        await still(p)
        toggle = p.locator(".switch").first
        await track(toggle.locator(".switch-knob"), ".switch")
        await toggle.click()
        await still(p)
        await track(toggle.locator(".switch-knob"), ".switch")


async def scrollers(browser, base):
    # An inset shadow follows the padding box. A wide border moves the hairline inside.
    async def check_edge(surface):
        assert await surface.evaluate("e => parseFloat(getComputedStyle(e).borderTopWidth) <= 1")

    async with scene(browser, base, "theme=dark") as p:
        await p.set_viewport_size({"width": 1280, "height": 440})
        await p.evaluate(f"{ST}.openSession('s04')")
        await still(p)
        await p.locator(".bottom-area textarea").fill("/")
        await still(p)
        await check_edge(p.locator(".command-list"))
        last = p.locator(".command-list [role=option]").last
        corner(await geometry(p.locator(".command-list [role=option]").first, ".command-list"), "left", "top")
        await p.keyboard.press("ArrowUp")
        await still(p)
        assert await last.get_attribute("aria-selected") == "true"
        assert await p.locator(".command-list .menu-scroll").evaluate("e => e.scrollTop > 0")
        corner(await geometry(last, ".command-list"), "right", "bottom")
        await p.keyboard.press("Escape")
        await p.evaluate(f"{ST}.openSession('s01')")
        await still(p)
        await check_edge(p.locator(".ask-card"))
        row = p.locator(".ask-card [data-choice]").first
        await row.evaluate("e => e.scrollIntoView({block:'start'})")
        await row.hover()
        g = await geometry(row, ".ask-card")
        assert await p.locator(".ask-card > div").evaluate("e => e.scrollTop > 0")
        assert g["gap"][0] == g["gap"][2] == g["inner"] == 8 and g["gap"][1] >= 8, g


async def settings(browser, base):
    async with scene(browser, base, "theme=light&module=settings") as p:
        await p.evaluate(f"{ST}.openSettings('general')")
        await still(p)
        field = p.locator("main .rounded-card button").last
        await field.hover()
        corner(await geometry(field, ".rounded-card"), "right", "bottom")
        await field.click()
        await still(p)
        first = p.get_by_role("menuitem").first
        await first.hover()
        g = await geometry(first, ".menu-popup")
        corner(g, "left", "top")
        assert g["inner"] == 6 and g["fill"] != "rgba(0, 0, 0, 0)", g


async def corners(browser, base):
    async with scene(browser, base, "theme=dark") as p:
        await p.evaluate(f"{ST}.openSession('s04')")
        await still(p)
        await p.locator("input[type=file]").first.set_input_files([
            {"name": name, "mimeType": "text/plain", "buffer": b"output"}
            for name in ("output.txt", "notes.txt")
        ])
        await still(p)
        tiles = p.locator(".composer-block [data-attachment]")
        assert await tiles.count() == 2
        button = tiles.first.locator("button.absolute")
        g = await geometry(button, ".composer-block")
        assert min(g["gap"]) >= 8 and g["shadow"] != "none", g
        b, tile = await button.bounding_box(), await tiles.last.bounding_box()
        assert tile["x"] - b["x"] - b["width"] >= 4
        await button.click()
        await still(p)
        assert await tiles.count() == 1


async def notice_copy(browser, base):
    async with scene(browser, base, "notify=s10&dialog=s10") as p:
        assert await p.locator(".w-notice .line-clamp-2").inner_text() == "请求确认：Hooks need review"
    async with scene(browser, base, "notify=s07") as p:
        for session, mark, text in (
            ("s07", "codex", "请求批准计划：插件接口 v0 实施计划"),
            ("s01", "claude", "请求运行一条命令"),
            ("s10", "codex", "提问：读屏名字放在哪里？"),
            ("s15", "agy", "请求确认：部署预览环境"),
            ("s05", "agy", "无法继续：进程意外退出"),
            ("s04", "claude", "导出 CSV 分页：改动小结"),
        ):
            await p.evaluate("s => window.coveDebug.notify(s)", session)
            await still(p)
            notice = p.locator(".w-notice")
            assert await notice.locator(".line-clamp-2").inner_text() == text, await notice.inner_text()
            assert await notice.locator(f'[data-notice-agent="{mark}"]').count() == 1, session


async def notice_layout(browser, base):
    for theme, lang, width in (("light", "zh", 1280), ("dark", "en", 360)):
        async with scene(browser, base, f"notify=s10&theme={theme}&lang={lang}", width) as p:
            notice = p.locator(".w-notice")
            await notice.hover()
            assert not await notice.locator("button, [role=button], input, textarea, select").count()
            assert await notice.get_attribute("role") != "button"
            assert await notice.get_by_role("img", name="Codex").count() == 1
            assert "Codex" not in await notice.inner_text()
            if lang == "en":
                assert await notice.locator(".line-clamp-2").inner_text() == "Question: Where should the accessible name live?"
            await notice.locator("[data-notice-agent]").evaluate("img => img.decode()")
            ok = await notice.evaluate("""el => {
                const app = el.querySelector("svg").parentElement;
                const mark = el.querySelector("[data-notice-agent]");
                const body = el.querySelector(".line-clamp-2");
                const line = parseFloat(getComputedStyle(body).lineHeight);
                const b = body.getBoundingClientRect(), a = app.getBoundingClientRect();
                const box = mark.parentElement.getBoundingClientRect(), n = el.getBoundingClientRect();
                const time = el.querySelector("span[data-notice-time]").getBoundingClientRect();
                return app.querySelector("path") && app.querySelector("circle") && mark.naturalWidth
                    && a.right < b.left && a.height === 2*line
                    && n.left >= 0 && n.right <= innerWidth && b.height <= 2*line
                    && box.height === line && box.width === line && box.left > b.right
                    && box.top === b.top && box.top >= time.bottom && box.right === time.right;
            }""")
            assert ok, (theme, width)
            await notice.press("Enter")
            await still(p)
            assert not await notice.count()
            assert await p.evaluate(f"{ST}.detail.id") == "s10"


# The icon rail's ground beside the sidebar's `side` and the main area's ground.
GROUND = """() => {
    const bg = e => getComputedStyle(e).backgroundColor;
    const probe = Object.assign(document.createElement('div'), {className: 'side-panel'});
    document.body.append(probe);
    const side = bg(probe);
    probe.remove();
    return {rail: bg(document.querySelector('nav[aria-label="模块"]')), side, main: bg(document.querySelector('main'))};
}"""


async def lights_ground(browser, base):
    """The traffic lights sit on one ground (modules §1): beside a sidebar, docked or called over the main area, the
    rail is the sidebar's `side`; with the sidebar folded away (and in the devices module, which has none) the row runs
    into the main area's bar, and the whole rail takes the main area's ground, parted from it by its hairline only,
    instead of splitting the lights across the rail's edge or hanging a grey block under them."""
    for theme in ("light", "dark"):
        async with scene(browser, base, f"theme={theme}") as p:
            docked = await p.evaluate(GROUND)
            assert docked["rail"] == docked["side"] != docked["main"], (theme, docked)
            await p.get_by_role("button", name="收起侧栏").click()
            await still(p)
            rail = p.get_by_role("navigation", name="模块")
            for module in ("定时任务", "设置", "设备", "会话"):
                await rail.get_by_role("button", name=module).first.click()
                await still(p)
                folded = await p.evaluate(GROUND)
                assert folded["rail"] == folded["main"] != folded["side"], (theme, module, folded)
        async with scene(browser, base, f"theme={theme}", width=900) as p:
            folded = await p.evaluate(GROUND)
            await p.get_by_role("button", name="展开侧栏").click()
            await still(p)
            over = await p.evaluate(GROUND)
            assert folded["rail"] == folded["main"] != folded["side"] and over["rail"] == over["side"], (theme, folded, over)


# Where a panel's resize edge draws its darker line, and where the panel's own hairline is: the sidebar's is its inset
# shadow (the last pixel inside it), the right panel's its 1px left border.
EDGE = """sel => {
    const panel = document.querySelector(sel), h = panel.querySelector(':scope > [role=separator]');
    const a = getComputedStyle(h, '::after'), r = h.getBoundingClientRect(), b = panel.getBoundingClientRect();
    const right = h.dataset.resizeEdge === 'right';
    return {line: right ? r.right - parseFloat(a.right) - 1 : r.left + parseFloat(a.left),
            hairline: right ? b.right - 1 : b.left, color: a.backgroundColor};
}"""


async def edge_lines(browser, base):
    """Pointing at a panel's resize edge darkens the panel's own hairline in place (components §1): the sidebar's and
    the file panel's, never a second line a few pixels beside it."""
    for theme in ("light", "dark"):
        async with scene(browser, base, f"theme={theme}", width=1440) as p:
            await p.evaluate(f"{ST}.openSession('s04')")
            await p.get_by_role("button", name="文件", exact=True).click()
            await p.locator("[data-file-tree]").wait_for()
            await still(p)
            for sel in (".sidebar-panel", "[data-file-panel]"):
                await p.locator(f"{sel} > [role=separator]").hover()
                await still(p)
                edge = await p.evaluate(EDGE, sel)
                assert edge["line"] == edge["hairline"] and edge["color"] != "rgba(0, 0, 0, 0)", (theme, sel, edge)


CASES = {
    "D35a": ("Skip and close on a single question decline once, ignore the draft and leave one Not answered receipt", dismiss_question),
    "D75": ("notifications write their body by permission, plan, question, screen confirmation, form, error and completion, leaving out the agent name and carrying the matching mark", notice_copy),
    "D188": ("in light, dark and narrow windows the app icon sits left, the row-end mark one line high, no actions, Return opens the session", notice_layout),
    "D182": ("with or without a target the background entry is concentric with the composer, the send bar and popover rows clear of the edges", composer),
    "D183": ("the device group's first and last row highlights and focus rings are inset, keeping the full-row hit zone", groups),
    "D184": ("the current segment of the conversation and task tabs and of switches, their pressed fill and small shadow, stay inside the track", tracks),
    "D185": ("after scrolling, the selected fill of the slash menu and the card still keeps its padding", scrollers),
    "D186": ("the settings group's trailing choice button and the popover menu's highlight are concentric with their container", settings),
    "D187": ("the attachment delete button keeps its shadow clear of the neighboring attachment", corners),
    "D218": ("in light and dark the traffic lights sit on one ground: the icon rail is the sidebar's beside a docked or called-over sidebar, and takes the main area's in every module once the sidebar is folded away", lights_ground),
    "D219": ("in light and dark pointing at the sidebar's and the file panel's resize edge darkens the panel's own hairline, drawing no second line beside it", edge_lines),
}
