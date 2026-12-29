"""Interaction regressions of the desktop devices module (modules §4), called by regress.py. The evidence is the sample mode's action log and the page, never waiting on fixed durations.

Run alone: python3 design/checks/devices.py (it starts the server itself, see harness.py).
"""

import asyncio
import json
import sys

from harness import ST, appeared, ROOT, open_desktop, desktop_server, settled, still
from playwright.async_api import TimeoutError as PlaywrightTimeout
from playwright.async_api import async_playwright

LOGO_OF = {"macos": "apple", "ios": "apple", "ipados": "apple", "linux": "linux", "windows": "windows"}

CHECK_STATE = """async ([domain, failed]) => {
  const {useSettings} = await import('/src/settings/store.ts');
  const data = structuredClone(useSettings.getState().data);
  data.domains[domain].check_failed = failed;
  useSettings.setState({data});
}"""

# The device module's rail cell and what sits beside it.
RAIL = """(() => {
  const rail = document.querySelector('nav[aria-label="模块"]');
  const cell = [...rail.querySelectorAll('button')].find((b) => b.title === '设备');
  return { module: window.coveDebug.state().module, current: cell?.getAttribute('aria-current') ?? null, label: cell?.getAttribute('aria-label') ?? null,
    dot: cell?.querySelector('.rail-dot')?.dataset.attention ?? null,
    navs: [...document.querySelectorAll('nav')].filter((n) => n !== rail).map((n) => n.getAttribute('aria-label')),
    fold: [...document.querySelectorAll('button')].some((b) => ['收起侧栏', '展开侧栏'].includes(b.getAttribute('aria-label'))) };
})()"""

# The graph as laid out: where each card sits against the hub, the column heads, the wires, logos and resources.
GRAPH = """(() => {
  const t = __frame().querySelector('[data-topology]');
  const hub = t.querySelector('[data-role="hub"]').getBoundingClientRect();
  const cards = [...t.querySelectorAll('[data-card]')];
  const own = (e) => e?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
  return {
    title: own(__frame().querySelector('[data-frame-head] h1')),
    left: cards.filter((c) => c.getBoundingClientRect().right <= hub.left).map((c) => c.dataset.card),
    right: cards.filter((c) => c.getBoundingClientRect().left >= hub.right).map((c) => c.dataset.card),
    heads: [...t.querySelectorAll('[data-column]')].map((c) => [c.dataset.column, own(c.querySelector('h3')), own(c.querySelector('[data-column-add] button'))]),
    wires: [...t.querySelectorAll('[data-wire]')].map((w) => w.dataset.wire).sort(),
    logos: Object.fromEntries(cards.map((c) => [c.dataset.card, c.querySelector('[data-platform-logo]')?.dataset.platformLogo ?? null])),
    usage: cards.filter((c) => c.querySelector('[data-usage]')).map((c) => c.dataset.card),
    local: cards.filter((c) => [...c.querySelectorAll('span')].some((s) => s.textContent.trim() === '本机')).map((c) => c.dataset.card),
  };
})()"""

# Every place on the canvas and the drawer, measured.
LAYOUT = """(() => {
  const main = document.querySelector('[data-module="devices"]'), drawer = document.querySelector('[data-drawer]');
  const t = __frame().querySelector('[data-topology]'), scroller = main.querySelector('.overflow-auto');
  const box = (e) => e?.getBoundingClientRect() ?? null;
  const hub = t && box(t.querySelector('[data-role="hub"]'));
  const cards = t ? [...t.querySelectorAll('[data-card]:not([data-role="hub"])')].map(box) : [];
  const drawerToken = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-drawer'));
  return { tier: t?.dataset.tier ?? null, canvas: scroller ? Math.round(box(scroller).width) : 0, canvasRight: scroller ? Math.round(box(scroller).right) : null,
    drawer: drawer ? { left: Math.round(box(drawer).left), width: Math.round(box(drawer).width), full: Math.round(box(drawer).width) === Math.round(box(main).width) } : null,
    drawerToken, overflow: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : false,
    inside: scroller ? cards.every((c) => c.left >= box(scroller).left - 0.5 && c.right <= box(scroller).right + 0.5) : true,
    below: hub ? cards.every((c) => c.top >= hub.bottom - 1) : null, wires: t ? t.querySelectorAll('[data-wire]').length === cards.length : null };
})()"""

FOCUSED = "(() => { const a = document.activeElement; return a?.dataset.card ?? (a?.dataset.category ? `category:${a.dataset.category}` : a?.closest('[data-column-add]') ? `add:${a.closest('[data-column-add]').dataset.columnAdd}` : a?.closest('[data-join-domain]') ? 'join' : a?.textContent.trim() ?? null); })()"
DRAWER = f"(() => {{ const d = {ST}.drawer; return d && (d.kind === 'card' ? `${{d.role}}:${{d.id}}${{d.page ? '/' + d.page : ''}}` : d.kind); }})()"
CONFIRM = """(() => { const c = document.querySelector('[data-confirm]'); if (!c) return null;
  const err = getComputedStyle(document.documentElement).getPropertyValue('--color-err').trim();
  const probe = document.createElement('i'); probe.style.color = err; document.body.append(probe); const red = getComputedStyle(probe).color; probe.remove();
  const buttons = [...c.querySelectorAll('button')];
  return { text: c.innerText.replace(/\\s+/g, ' ').trim(), focus: document.activeElement?.textContent.trim() ?? null,
    action: buttons.at(-1)?.textContent.trim() ?? null, red: getComputedStyle(buttons.at(-1)).backgroundColor === red }; })()"""
# Any element in the current domain's frame drawn in the error colour (text, fill, background or stroke), meters left out.
RED = """(() => {
  const probe = document.createElement('i'); probe.style.color = 'var(--color-err)'; document.body.append(probe);
  const red = getComputedStyle(probe).color; probe.remove();
  return [...__frame().querySelectorAll('*')].filter((e) => !e.closest('[data-res-metric]') && e.getClientRects().length > 0)
    .filter((e) => { const cs = getComputedStyle(e); return [cs.color, cs.backgroundColor, cs.fill, cs.stroke].includes(red); }).length;
})()"""
FRAME = "window.__frame = () => document.querySelector(`[data-domain-frame=\"${window.coveDebug.state().domain}\"]`)"
LIT = "[...__frame().querySelectorAll('[data-card]')].filter((c) => c.dataset.lit === 'true').map((c) => c.dataset.card)"


async def install_platform(browser, base: str) -> None:
    """D222: switch the command locally. A shell-only result has no platform picker."""
    page = await open_desktop(browser, base, "module=devices&still")
    try:
        await page.evaluate("""() => {
          window.copies = [];
          Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => window.copies.push(text)}});
        }""")
        await page.locator("[data-domain-frame='studio'] [data-column-add='node'] button").click()
        await still(page)
        row = page.locator("[data-copy-row='command']")
        code = page.locator("[data-copy-row='code'] [data-value]")
        token = await code.inner_text()
        command = row.locator("[data-value]")
        copy = row.locator("code + button")
        shell = await command.inner_text()
        assert shell.endswith("/install.sh | sh") and token not in shell
        assert await row.get_by_role("radio", name="macOS · Linux").get_attribute("aria-checked") == "true"
        await copy.click()
        await row.get_by_role("radio", name="Windows").click()
        windows = await command.inner_text()
        assert windows.startswith("curl.exe ") and windows.endswith("/install.ps1' | Out-String | iex")
        assert token not in windows and await code.inner_text() == token
        assert await page.locator("[data-expires]").inner_text() == "10:00"
        await copy.click()
        assert await page.evaluate("window.copies") == [shell, windows]
        await page.set_viewport_size({"width": 360, "height": 700})
        await still(page)
        assert await command.inner_text() == windows and await code.inner_text() == token
        assert await row.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        await row.get_by_role("radio", name="macOS · Linux").press("Space")
        assert await command.inner_text() == shell
        await row.get_by_role("radio", name="Windows").click()
        joins = await page.evaluate("window.coveDebug.log().filter(x => x.action === 'node/create_join')")
        assert joins == [{"action": "node/create_join", "domain": "studio"}]
        await page.evaluate("""async () => {
          const {useDevices} = await import('/src/devices/store.ts');
          const state = useDevices.getState();
          state.expire(state.pairing);
        }""")
        await still(page)
        assert not await copy.count()
        await page.locator("[data-expired] + button").click()
        await still(page)
        assert await code.inner_text() != token and await command.inner_text() == windows
        assert await page.evaluate("window.coveDebug.log().filter(x => x.action === 'node/create_join')") == joins * 2
        await page.evaluate("""async () => {
          const {useDevices} = await import('/src/devices/store.ts');
          const {windowsCommand, ...pairing} = useDevices.getState().pairing;
          useDevices.setState({pairing});
        }""")
        await still(page)
        assert await row.get_by_role("radiogroup").count() == 0 and await command.inner_text() == shell
        await copy.click()
        assert await page.evaluate("window.copies") == [shell, windows, shell]
        # A missing sample hub cannot supply a command. No live request is pending.
        await page.evaluate("""async () => {
          const {useDevices} = await import('/src/devices/store.ts');
          const {useSettings} = await import('/src/settings/store.ts');
          const data = structuredClone(useSettings.getState().data);
          delete data.domains.studio;
          useSettings.setState({data});
          useDevices.getState().regenerate();
        }""")
        await still(page)
        drawer = page.locator("[data-drawer='addNode']")
        assert await drawer.count() == 1
        assert not await drawer.locator("[data-copy-row], [role='status']").count()
        assert not page.errors, page.errors
    finally:
        await page.close()


# An agent's row as read: its words, its buttons, and what is open under it.
AGENT_ROWS = """(() => Object.fromEntries([...document.querySelectorAll('[data-agent-row]')].map((row) => {
  const setup = row.querySelector('[data-setup]'), buttons = [...row.firstElementChild.querySelectorAll('button')].map((b) => b.textContent.trim());
  const text = row.firstElementChild.textContent.replace(/\\s+/g, ' ').trim();
  return [row.dataset.agentRow, { text, buttons, setup: setup && [setup.dataset.setup, setup.dataset.setupState, [...setup.querySelectorAll('button')].map((b) => b.textContent.trim())] }];
})))()"""
ALL_BUTTON = "[...document.querySelector('[data-drawer] h2').parentElement.querySelectorAll('button')].map((b) => b.textContent.trim())"


async def agent_setups(browser, base: str) -> None:
    """Install, update and sign in from a node's Agents page: one by one, all at once, one that fails, and a sign-in."""

    async def opened(query=""):
        page = await open_desktop(browser, base, "module=devices&domain=lab" + query)
        await page.evaluate(FRAME)
        await page.evaluate("""() => { window.opened = []; window.open = (url) => { window.opened.push(url); return null; };
          window.copies = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.copies.push(t); } } }); }""")
        await page.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'node', id: 'build-01', page: 'agents' }})")
        await settled(page)
        return page

    async def press(page, name, row=None):
        await page.locator(f"[data-agent-row='{row}']" if row else "[data-drawer]").get_by_role("button", name=name, exact=True).first.click()
        await settled(page)

    async def sent(page):
        log = await page.evaluate("window.coveDebug.log().filter((x) => x.action.startsWith('agent/'))")
        assert all(x["machine"] == "build-01" for x in log), log
        return [(x["action"], x["agent"]) for x in log]

    async def done(page, row):
        await page.wait_for_function(f"!document.querySelector('[data-agent-row=\"{row}\"]').textContent.includes('停止')", timeout=10000)
        await settled(page)

    # One by one: what each row offers, its terminal under it, and what is left to do in the title.
    page = await opened()
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["claude"] == {"text": "Claude Code2.4.0 → 2.4.1更新", "buttons": ["更新"], "setup": None}, rows
    assert rows["codex"] == {"text": "Codex0.98.0 → 0.99.0更新登录", "buttons": ["更新", "登录"], "setup": None}, rows
    assert rows["agy"] == {"text": "Antigravity未安装安装", "buttons": ["安装"], "setup": None}, rows
    assert await page.evaluate(ALL_BUTTON) == ["全部安装并更新"]
    assert await page.evaluate("(() => { const d = document.querySelector('[data-drawer]'); return [...d.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= d.getBoundingClientRect().right + 0.5); })()")
    await press(page, "安装", "agy")
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["agy"]["buttons"] == ["停止"] and "正在安装" in rows["agy"]["text"] and rows["agy"]["setup"][:2] == ["install", "running"], rows
    lines = await page.evaluate("(() => { const e = document.querySelector('[data-setup] pre'); return Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)); })()")
    assert 11 <= lines <= 13, lines
    await done(page, "agy")
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["agy"] == {"text": "Antigravity1.5.30未登录登录", "buttons": ["登录"], "setup": None}, rows
    assert await page.evaluate("!!__frame().querySelector('[data-card=\"node:build-01\"] [data-agent=\"agy\"]')")
    assert await page.evaluate(ALL_BUTTON) == ["全部更新"]
    await press(page, "更新", "claude")
    assert (await page.evaluate(AGENT_ROWS))["claude"]["setup"][:2] == ["update", "running"]
    await done(page, "claude")
    assert (await page.evaluate(AGENT_ROWS))["claude"] == {"text": "Claude Code2.4.1已登录", "buttons": [], "setup": None}
    # One thing left to do: its own button is enough.
    assert await page.evaluate(ALL_BUTTON) == []
    assert await sent(page) == [("agent/install", "agy"), ("agent/update", "claude")]

    # Signing in: the page hands back a code to paste here; an empty field cannot be submitted.
    await press(page, "登录", "agy")
    rows = await page.evaluate(AGENT_ROWS)
    assert "等待登录" in rows["agy"]["text"] and rows["agy"]["setup"] == ["login", "running", ["打开登录页", "复制链接", "提交"]], rows
    field, submit = page.get_by_role("textbox", name="粘贴授权码"), page.get_by_role("button", name="提交")
    assert await submit.is_disabled()
    await field.fill("  ")
    assert await submit.is_disabled()
    await field.fill("4/0Ab-code")
    await field.press("Enter")
    await done(page, "agy")
    assert (await page.evaluate(AGENT_ROWS))["agy"] == {"text": "Antigravity1.5.30已登录", "buttons": [], "setup": None}
    # The other kind: a one-time code to enter on the page. Both open and copy here, and Stop leaves the agent as it was.
    await press(page, "登录", "codex")
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["codex"]["setup"] == ["login", "running", ["复制", "打开登录页", "复制链接"]], rows
    assert await page.locator("[data-login-code]").inner_text() == "K7QM-2XRPT" and await page.get_by_role("textbox", name="粘贴授权码").count() == 0
    for name in ("复制", "打开登录页", "复制链接"):
        await press(page, name, "codex")
    link = "https://auth.openai.com/codex/device"
    assert await page.evaluate("[window.opened, window.copies]") == [[link], ["K7QM-2XRPT", link]]
    await press(page, "停止", "codex")
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["codex"] == {"text": "Codex0.98.0 → 0.99.0更新登录", "buttons": ["更新", "登录"], "setup": None}, rows
    assert (await sent(page))[2:] == [("agent/login", "agy"), ("agent/login", "codex")]
    assert not page.errors, page.errors
    await page.close()

    # All at once: each is asked for once, no terminal opens, each row runs and can be stopped on its own.
    page = await opened("&still")
    await press(page, "全部安装并更新")
    rows = await page.evaluate(AGENT_ROWS)
    assert all(r["buttons"] == ["停止"] and r["setup"] is None for r in rows.values()), rows
    assert await page.evaluate(ALL_BUTTON) == [] and sorted(await sent(page)) == [("agent/install", "agy"), ("agent/update", "claude"), ("agent/update", "codex")]
    await press(page, "停止", "codex")
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["codex"]["buttons"] == ["更新", "登录"] and rows["claude"]["buttons"] == rows["agy"]["buttons"] == ["停止"], rows
    assert not page.errors, page.errors
    await page.close()

    # In English the words are longer: nothing in a row or under it overlaps or is cut, whatever runs.
    page = await opened("&still&lang=en")
    await press(page, "Sign In", "codex")
    await press(page, "Update", "claude")
    await press(page, "Install", "agy")
    crowded = await page.evaluate("""(() => { const bad = [];
      for (const row of document.querySelectorAll('[data-agent-row]')) for (const line of [row.firstElementChild, ...row.querySelectorAll('[data-setup] > span')]) {
        const parts = [...line.querySelectorAll('span, button')].filter((e) => e.childElementCount === 0 && e.textContent.trim());
        const range = document.createRange(), boxes = parts.map((e) => { range.selectNodeContents(e); return [e.textContent, range.getBoundingClientRect(), e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'hidden']; });
        boxes.forEach(([a, x, cut], i) => { if (cut) bad.push(['cut', a]); for (const [b, y] of boxes.slice(i + 1)) if (x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1) bad.push([a, b]); });
      } return bad; })()""")
    assert crowded == [], crowded
    assert not page.errors, page.errors
    await page.close()

    # One fails: only its output opens, with Close and Retry; the others finish. Retry shows its terminal.
    page = await opened("&outcome=node")
    await press(page, "全部安装并更新")
    for row in ("claude", "codex", "agy"):
        await done(page, row)
    rows = await page.evaluate(AGENT_ROWS)
    assert rows["agy"]["text"] == "Antigravity安装失败" and rows["agy"]["setup"] == ["install", "failed", ["关闭", "重试"]], rows
    assert "Fatal: Could not connect" in await page.locator("[data-setup] pre").inner_text()
    assert rows["claude"]["text"] == "Claude Code2.4.1已登录" and rows["codex"]["text"] == "Codex0.99.0未登录登录", rows
    await press(page, "重试", "agy")
    assert (await page.evaluate(AGENT_ROWS))["agy"]["setup"][:2] == ["install", "running"]
    await done(page, "agy")
    await press(page, "关闭", "agy")
    assert (await page.evaluate(AGENT_ROWS))["agy"] == {"text": "Antigravity未安装安装", "buttons": ["安装"], "setup": None}
    assert (await sent(page)).count(("agent/install", "agy")) == 2
    assert not page.errors, page.errors
    await page.close()


CASES = {"D89": ("Agents: install, update and sign in one by one or all at once, stop, fail and retry", agent_setups)}


async def desktop(browser, base: str, ok) -> None:
    pg = None

    async def fresh(query="", width=1280, height=800):
        nonlocal pg
        if pg is not None:
            await pg.close()
        pg = await open_desktop(browser, base, query, width, height)
        # Every domain's graph is on the canvas, one under another; a check reads the one the window works in.
        await pg.evaluate(FRAME)
        await settled(pg)

    async def log(action):
        return await pg.evaluate(f"window.coveDebug.log().filter((x) => x.action === {action!r})")

    async def until(js):
        """Waits for a condition in the page (a round moving on), not for a length of time; never met is a False."""
        try:
            await pg.wait_for_function(js, timeout=10000)
        except PlaywrightTimeout:
            return False
        await settled(pg)
        return True

    async def open_card(card, page=None):
        role, dev = card.split(":")
        target = f", page: '{page}'" if page else ""
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: '{role}', id: '{dev}'{target} }})")
        await settled(pg)

    async def button(name, within="[data-drawer]"):
        """Clicks a button by its name; one that is not there is a False (that check fails, the run goes on)."""
        found = pg.locator(within).get_by_role("button", name=name, exact=True)
        if await found.count() == 0:
            return False
        await found.first.click()
        await settled(pg)
        return True

    async def ask(name):
        if not await button(name) or not await appeared(pg, "[data-confirm]"):
            return None
        return await pg.evaluate(CONFIRM)

    async def answer(name):
        await button(name, "[data-confirm]")

    # D83 “Devices” on the icon rail sits last: ⌘6 switches there; no sidebar and no collapse-sidebar button, ⌘\ does nothing; it carries a red dot when a device in any joined domain errors
    await fresh()
    await pg.keyboard.press("Meta+Digit6")
    await settled(pg)
    both = await pg.evaluate(RAIL)
    await pg.keyboard.press("Meta+Backslash")
    await settled(pg)
    folded = (await pg.evaluate(f"{ST}.sidebar"), await pg.evaluate(RAIL))
    await fresh("module=devices&domains=1")
    studio = await pg.evaluate(RAIL)
    ok(
        "D83 “Devices” on the icon rail: ⌘6 enters the devices module, no sidebar and no collapse-sidebar button, ⌘\\ does nothing; with 实验室 joined (backup failed, disk full) it has a red dot read “Devices error”, with only 工坊 no dot",
        both["module"] == "devices" and both["current"] == "page" and both["navs"] == [] and not both["fold"]
        and both["dot"] == "error" and "设备出错" in (both["label"] or "")
        and folded[0] == "docked" and folded[1]["navs"] == []
        and studio["dot"] is None,
        (both, folded, studio),
    )

    # D84 the graph is drawn by connection: nodes in the left column, the hub in the middle, clients in the right, one line per card; column heads “Nodes 2 · Add” and “Clients 3 · Pair”; platform icons follow the device; resources only on online node cards
    platforms = {k: v["platform"] for k, v in json.loads((ROOT / "design/fixtures/settings.json").read_text(encoding="utf-8"))["demo"]["devices"].items()}
    await fresh("module=devices")
    g_s = await pg.evaluate(GRAPH)
    await fresh("module=devices&domain=lab")
    g_l = await pg.evaluate(GRAPH)
    ok(
        "D84 the devices module's graph: three columns nodes | hub | clients, one line per card; column heads write the count with “Add” and “Pair”; 工坊's MacBook Pro has one card on each side, both reading This device; platform icons follow the device; CPU, memory and disk only on online node cards",
        g_s["title"] == "工坊" and g_s["left"] == ["node:mini", "node:mbp"] and g_s["right"] == ["client:mbp", "client:iphone", "client:ipad"]
        and g_s["heads"] == [["node", "节点 2", "添加"], ["client", "客户端 3", "配对"]]
        and g_s["wires"] == sorted(g_s["left"] + g_s["right"]) and g_s["local"] == ["node:mbp", "client:mbp"]
        and g_s["usage"] == ["node:mini", "node:mbp"]
        and all(logo == LOGO_OF[platforms[card.split(":")[1]]] for g in (g_s, g_l) for card, logo in g["logos"].items())
        and g_l["left"] == ["node:studio", "node:build-01", "node:build-02", "node:win-pc"] and g_l["right"] == ["client:mbp", "client:iphone"]
        and g_l["usage"] == ["node:studio", "node:build-01", "node:win-pc"],
        (g_s, g_l),
    )

    # D85 the drawer is a fixed 372 wide, pushing the canvas aside (not covering the graph); clicking a card opens that card's drawer with that card outlined; clicking empty canvas closes it; toggling the drawer sends no requests
    await fresh("module=devices")
    sent = await pg.evaluate("window.coveDebug.log().length")
    before = await pg.evaluate(LAYOUT)
    await pg.locator("[data-card='hub:mini']").click()
    await settled(pg)
    opened = (await pg.evaluate(LAYOUT), await pg.evaluate(DRAWER), await pg.evaluate("__frame().querySelector('[data-card=\"hub:mini\"]').dataset.selected"))
    await pg.locator("[data-card='node:mbp']").click()
    await settled(pg)
    switched = await pg.evaluate(DRAWER)
    blank = await pg.evaluate("(() => { const b = document.querySelector('[data-module=\"devices\"] .overflow-auto').getBoundingClientRect(); return [b.left + 8, b.bottom - 8]; })()")
    await pg.mouse.click(*blank)
    await settled(pg)
    closed = (await pg.evaluate(DRAWER), await pg.evaluate(LAYOUT))
    ok(
        "D85 the drawer is drawer wide (372) and pushes the canvas: the canvas's right edge is the drawer's left, the canvas 372 narrower; clicking the hub card opens the hub's drawer with the card outlined, clicking a node card swaps to the node's; clicking empty canvas closes it and the canvas returns to its width; no requests sent",
        opened[0]["drawer"] == {"left": opened[0]["canvasRight"], "width": 372, "full": False} and opened[0]["drawerToken"] == 372
        and before["canvas"] - opened[0]["canvas"] == 372 and opened[1] == "hub:mini" and opened[2] == "true"
        and switched == "node:mbp" and closed[0] is None and closed[1]["canvas"] == before["canvas"]
        and await pg.evaluate("window.coveDebug.log().length") == sent,
        (before, opened, switched, closed),
    )

    # D86 keyboard: arrows move between cards (up and down within a column, stopping at the ends, left and right changing columns); Return opens the drawer; Esc in the second level returns to the first with focus on that category; another Esc closes it with focus back on the card
    await fresh("module=devices")
    await pg.locator("[data-card='node:mini']").focus()
    walked = []
    for key in ("ArrowDown", "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowLeft"):
        await pg.keyboard.press(key)
        walked.append(await pg.evaluate(FOCUSED))
    await pg.keyboard.press("Enter")
    await settled(pg)
    entered = await pg.evaluate(DRAWER)
    await pg.locator("[data-category='backup']").focus()
    await pg.keyboard.press("Enter")
    await settled(pg)
    second = await pg.evaluate(DRAWER)
    await pg.keyboard.press("Escape")
    await settled(pg)
    first = (await pg.evaluate(DRAWER), await pg.evaluate(FOCUSED))
    await pg.keyboard.press("Escape")
    await settled(pg)
    gone = (await pg.evaluate(DRAWER), await pg.evaluate(FOCUSED))
    ok(
        "D86 arrows move between cards: Mac mini ↓ MacBook Pro → hub → client MacBook Pro ↓ iPhone ↓ iPad ↓ stopping at iPad ← hub; Return opens the hub drawer; Esc from the backup second level returns to the first with focus on “Backup & recovery key”, another Esc closes it with focus back on the hub card",
        walked == ["node:mbp", "hub:mini", "client:mbp", "client:iphone", "client:ipad", "client:ipad", "hub:mini"]
        and entered == "hub:mini" and second == "hub:mini/backup" and first == ("hub:mini", "category:backup") and gone == (None, "hub:mini"),
        (walked, entered, second, first, gone),
    )

    # D87 Add Node: the install command and the join code each on a row with their own copy (right after their monospaced block); valid for 10 minutes; node/create_join logged once; Esc closes it with focus back on “Add”. Pairing a client: a QR code and a link, client/create_pairing logged once
    await fresh("module=devices&still")
    await button("添加", "[data-column-add='node']")
    rows = await pg.evaluate(
        "[...document.querySelectorAll('[data-copy-row]')].map((r) => [r.dataset.copyRow, r.querySelector('[data-value]').textContent.trim(), [...r.querySelectorAll('code + button')].map((b) => b.textContent.trim())])"
    )
    expiry = await pg.evaluate("document.querySelector('[data-expires]')?.textContent.trim() ?? null")
    joins = await log("node/create_join")
    await pg.keyboard.press("Escape")
    await settled(pg)
    back = (await pg.evaluate(DRAWER), await pg.evaluate(FOCUSED))
    await button("配对", "[data-column-add='client']")
    pairing = await pg.evaluate("[document.querySelector('[data-drawer] svg.qr') !== null, document.querySelector('[data-pairing-link]')?.textContent.trim() ?? '']")
    pairs = await log("client/create_pairing")
    # Every domain's graph is on the canvas: 实验室's “Pair” pairs with 实验室's hub, the window now working there.
    await pg.locator("[data-domain-frame='lab'] [data-column-add='client'] button").click()
    await settled(pg)
    switched = (await pg.evaluate(f"{ST}.domain"), await pg.evaluate(DRAWER), [x["domain"] for x in await log("client/create_pairing")])
    command, code = (rows + [None, None])[:2]
    ok(
        "D87 Add Node: “Install command” and “Join code” on two rows, each monospaced block followed by one copy button (Copy command, Copy join code), the command ending in /install.sh | sh without the join code inside; valid for 10:00; node/create_join logged once (工坊); Esc closes it with focus back on “Add”;"
        "pairing a client shows a QR code and a cove://connect link, client/create_pairing logged once; 实验室's “Pair” then pairs with 实验室, the window working there",
        command is not None and code is not None and command[0] == "command" and command[1].endswith("/install.sh | sh") and code[0] == "code" and code[1] not in command[1]
        and command[2] == ["复制命令"] and code[2] == ["复制加入码"] and expiry == "10:00"
        and joins == [{"action": "node/create_join", "domain": "studio"}] and back == (None, "add:node")
        and pairing[0] and pairing[1].startswith("cove://connect?") and pairs == [{"action": "client/create_pairing", "domain": "studio"}] and switched == ("lab", "pairClient", ["studio", "lab"]),
        (rows, expiry, joins, back, pairing, pairs, switched),
    )

    # D88 Update All (实验室: hub 0.1.0, build-01 online and build-02 offline both behind): only in the hub drawer's version row; the dialog says once what will update, “Update” is not red;
    # updating sends one update/start, the version row writes progress and the cards write state; on a node failure the version row reads “1 update failed · Retry”, Retry sending one update/retry; on a hub failure the node cards don't move
    round_over = "!document.querySelector('[data-version-row=\"hub\"]').textContent.includes('正在更新')"
    STEPS = "Object.fromEntries([...__frame().querySelectorAll('[data-card]')].filter((c) => c.querySelector('[data-update]')).map((c) => [c.dataset.card, c.querySelector('[data-update]').dataset.update]))"
    VERSION = "document.querySelector('[data-version-row=\"hub\"]').textContent.replace(/\\s+/g, ' ').trim()"
    await fresh("module=devices&domain=lab&still")
    await open_card("node:build-01")
    node_buttons = await pg.evaluate("document.querySelectorAll('[data-version-row=\"node\"] button').length")
    await open_card("hub:studio")
    await pg.evaluate(CHECK_STATE, ["lab", True])
    await settled(pg)
    check_failed = await pg.evaluate(VERSION)
    await pg.evaluate(CHECK_STATE, ["lab", False])
    await settled(pg)
    check_ok = await pg.evaluate(VERSION)
    ok("D88 a failed hub update check keeps the version and the cached updates, the notice gone once recovered",
       check_failed == "版本0.1.0无法检查更新全部更新" and check_ok == "版本0.1.0全部更新", (check_failed, check_ok))
    asked = await ask("全部更新")
    await answer("更新")
    await settled(pg)
    running = (await pg.evaluate(VERSION), await pg.evaluate(STEPS))
    during = await pg.locator("[data-version-row=hub] button").count()
    await until(round_over)
    done = (await pg.evaluate(VERSION), await pg.evaluate(STEPS), await log("update/start"))
    await fresh("module=devices&domain=lab&still&outcome=node")
    await open_card("hub:studio")
    await ask("全部更新")
    await answer("更新")
    await until(round_over)
    node_failed = (await pg.evaluate(VERSION), await pg.evaluate(STEPS))
    await button("重试")
    retried = await log("update/retry")
    await fresh("module=devices&domain=lab&still&outcome=hub")
    await open_card("hub:studio")
    await ask("全部更新")
    await answer("更新")
    await until(round_over)
    hub_failed = (await pg.evaluate(VERSION), await pg.evaluate(STEPS))
    ok(
        "D88 Update All: a node drawer has no update button; the hub's version row “Update All” pops “Update all to 0.1.1?” “The hub and 2 nodes will update to 0.1.1”, focus on Cancel, “Update” not red; sends one update/start;"
        "while running the version row has no “Update All” button, showing “Updating 0/2”, the hub card “Updating”, and afterwards the hub and build-01 say “Updated”, the version row 0.1.1, the offline build-02 unmoved; a node failure shows “1 update failed · Retry”, Retry sending one update/retry; a hub failure only the hub card “Update failed”",
        node_buttons == 0
        and asked is not None and "全部更新到 0.1.1？" in asked["text"] and "中枢、2 个节点更新到 0.1.1" in asked["text"] and asked["focus"] == "取消" and asked["action"] == "更新" and not asked["red"]
        and during == 0 and running == ("版本正在更新 0/2", {"hub:studio": "updating"})
        and done[0] == "版本0.1.1检查更新" and done[1] == {"hub:studio": "updated", "node:build-01": "updated"} and done[2] == [{"action": "update/start", "domain": "lab"}]
        and node_failed == ("版本1 个更新失败重试", {"hub:studio": "updated", "node:build-01": "failed"})
        and retried == [{"action": "update/retry", "domain": "lab"}]
        and hub_failed == ("版本更新失败重试", {"hub:studio": "failed"}),
        (node_buttons, asked, running, during, done, node_failed, retried, hub_failed),
    )

    # Check for Updates: a hub already current shows the button; a failed check keeps its notice and the button; tapping sends one update/check, writes Checking without a button, then clears the notice
    await fresh("module=devices&domain=studio&still")
    await open_card("hub:mini")
    await pg.evaluate(CHECK_STATE, ["studio", True])
    await settled(pg)
    manual_failed = await pg.evaluate(VERSION)
    manual_click = await button("检查更新")
    manual_checking = await pg.evaluate(VERSION)
    manual_buttons = await pg.locator("[data-version-row=hub] button").count()
    manual_cleared = await until("!document.querySelector('[data-version-row=\"hub\"]').textContent.includes('正在检查')")
    manual_done = await pg.evaluate(VERSION)
    manual_log = await log("update/check")
    ok(
        "D88 Check for Updates: a hub already current shows “Check for Updates” beside a failed check; tapping sends one update/check with no confirmation, the version row writes “Checking” with no button, then the notice clears and the button returns",
        manual_click and manual_failed == "版本0.1.1无法检查更新检查更新"
        and manual_checking == "版本0.1.1正在检查" and manual_buttons == 0 and manual_cleared
        and manual_done == "版本0.1.1检查更新" and manual_log == [{"action": "update/check", "domain": "studio"}],
        (manual_click, manual_failed, manual_checking, manual_buttons, manual_cleared, manual_done, manual_log),
    )

    # D90 Join Domain: always the canvas's top right (one domain or several; the icon rail has the domain filter only with several): it opens the drawer with focus in the pairing link
    # input; Esc first leaves the input (flows key handling), another Esc closes it with focus back on “Join Domain”
    JOIN = "[...document.querySelectorAll('[data-join-domain] button')].map((b) => b.textContent.trim())"
    MENU = "document.querySelector('nav[aria-label=\"模块\"] [aria-haspopup=\"menu\"]') !== null"

    async def join_and_back():
        await pg.locator("[data-join-domain] button").click()
        await still(pg)
        joined = (await pg.evaluate(f"{ST}.module"), await pg.evaluate(DRAWER), await pg.evaluate("document.activeElement?.closest('[data-join-form]') !== null && document.activeElement.tagName"))
        await pg.keyboard.press("Escape")
        await settled(pg)
        left_field = await pg.evaluate(DRAWER)
        await pg.keyboard.press("Escape")
        await settled(pg)
        return joined, left_field, (await pg.evaluate(DRAWER), await pg.evaluate(FOCUSED))

    await fresh("module=devices")
    several = (await pg.evaluate(MENU), await pg.evaluate(JOIN), await join_and_back())
    await fresh("module=devices&domains=1")
    one = (await pg.evaluate(MENU), await pg.evaluate(JOIN), await join_and_back())
    back = (("devices", "joinDomain", "INPUT"), "joinDomain", (None, "join"))
    ok(
        "D90 Join Domain: with two domains and with one, the canvas's top right “Join Domain” opens the drawer with focus in the pairing link input, the first Esc only leaving the input and the second closing it with focus back on it; the icon rail has the domain filter only with two",
        several == (True, ["加入域"], back) and one == (False, ["加入域"], back),
        (several, one),
    )

    # D91 the canvas tiers by its own width (not the window's): wide, medium and narrow, and narrower still the hub on top with two columns below (an offline dashed line not lying on the segment a live line shares); with the drawer open a narrower canvas drops a tier too; in a narrow window the drawer fills it, leaving no canvas; none overflow horizontally
    tiers = {}
    for width in (1280, 1100, 900, 760):
        await fresh("module=devices&domain=lab", width)
        tiers[width] = await pg.evaluate(LAYOUT)
    spine_apart = await pg.evaluate(
        "(() => { const svg = __frame().querySelector('[data-topology] svg').getBoundingClientRect(), wire = __frame().querySelector('[data-wire=\"node:build-02\"]').getBBox(),"
        " live = __frame().querySelector('[data-card=\"node:build-01\"]').getBoundingClientRect(); return svg.top + wire.y >= live.top; })()"
    )
    await fresh("module=devices&domain=lab", 1280)
    await open_card("hub:studio")
    tiers["1280+drawer"] = await pg.evaluate(LAYOUT)
    await fresh("module=devices&domain=lab", 640)
    await open_card("hub:studio")
    narrow_drawer = await pg.evaluate("(() => { const d = document.querySelector('[data-drawer]'), m = document.querySelector('[data-module=\"devices\"]'); return [!!d && Math.round(d.getBoundingClientRect().width) === Math.round(m.getBoundingClientRect().width), __frame() === null]; })()")
    await fresh("module=devices&data=worst", 400)
    compact = await pg.evaluate("""(() => {
      const t = __frame().querySelector('[data-topology]');
      const name = [...t.querySelectorAll('[data-role=client] [data-name]')].find(e => e.textContent === 'iPhone');
      const cpu = [...t.querySelectorAll('[data-res-metric=cpu] [aria-hidden=true]')];
      const fits = el => el.scrollWidth <= el.clientWidth + 1;
      const counts = [...t.querySelectorAll('h3')].every(el => {
        const label = el.getBoundingClientRect(), button = el.parentElement.querySelector('button').getBoundingClientRect();
        return fits(el) && label.top >= button.top && label.bottom <= button.bottom;
      });
      return { counts, phone: !!name && name.clientHeight <= parseFloat(getComputedStyle(name).lineHeight) + 1,
        cores: !!cpu.length && cpu.every(row => fits(row) && [...row.children].every(c => c.getBoundingClientRect().width >= 1)) };
    })()""")
    ok(
        "D91 the topology's three tiers by canvas width: 1280 wide tier, 1100 medium, 900 narrow, 760 hub on top with two columns below, build-02's dashed line starting only below build-01's segment; at 1280 with the drawer open it drops to narrow; all cards inside the canvas, one line per card, no horizontal overflow; at 640 opening the drawer fills the main area; at 400 the column heads, the iPhone's name and per-core usage are all fully readable",
        [tiers[w]["tier"] for w in (1280, 1100, 900, 760)] == ["l", "m", "s", "stack"] and tiers["1280+drawer"]["tier"] == "s"
        and tiers[760]["below"] is True and spine_apart is True
        and all(v["inside"] and v["wires"] and not v["overflow"] for v in tiers.values())
        and narrow_drawer == [True, True] and all(compact.values()),
        (tiers, spine_apart, narrow_drawer, compact),
    )

    # D92 states: an unreachable hub isn't red — the frame head reads “Unreachable · Retry”, all lines dashed, all cards faded, neither column able to add; in 实验室 a failed backup is one red-dotted row on the hub card “Backup failed” (the reason on the backup page), build-02 offline only its line dashed, a hollow dot and “Offline 1 day”
    await fresh("module=devices&conn=hub")
    out = await pg.evaluate(
        "({ conn: __frame().querySelector('[data-domain-conn]')?.dataset.domainConn ?? null, head: [...__frame().querySelectorAll('[data-frame-head] button')].map((b) => b.textContent.trim()),"
        " dashed: [...__frame().querySelectorAll('[data-wire]')].every((w) => w.dataset.dashed === 'true'), faded: [...__frame().querySelectorAll('[data-card]')].every((c) => c.querySelector('.faded')),"
        " adds: [...__frame().querySelectorAll('[data-column-add] button')].map((b) => b.disabled) })"
    )
    out_red = await pg.evaluate(RED)
    await fresh("module=devices&domain=lab")
    states = await pg.evaluate(
        "({ backup: [...__frame().querySelectorAll('[data-backup]')].map((b) => [b.closest('[data-card]').dataset.card, b.textContent.trim()]),"
        " dashed: [...__frame().querySelectorAll('[data-wire]')].filter((w) => w.dataset.dashed === 'true').map((w) => w.dataset.wire),"
        " offline: __frame().querySelector('[data-card=\"node:build-02\"] [data-offline]')?.textContent.trim() ?? null,"
        " offlineUsage: __frame().querySelector('[data-card=\"node:build-02\"] [data-usage]') !== null })"
    )
    await open_card("hub:studio", "backup")
    reason = await pg.evaluate("document.querySelector('[data-drawer] [data-backup=\"failed\"]')?.textContent.trim() ?? null")
    ok(
        "D92 unreachable hub: the frame head reads “Unreachable” and “Retry”, all lines dashed, all cards faded, neither column's “Add” / “Pair” usable, nothing red; 实验室: one row on the hub card “Backup failed” (no reason), the reason on the backup page; only build-02's line dashed, writing “Offline 1 day”, no resources drawn",
        out == {"conn": "unreachable", "head": ["重试"], "dashed": True, "faded": True, "adds": [True, True]} and out_red == 0
        and states == {"backup": [["hub:studio", "备份失败"]], "dashed": ["node:build-02"], "offline": "离线 1 天", "offlineUsage": False}
        and reason is not None and "硬盘空间不足" in reason,
        (out, out_red, states, reason),
    )

    # D93 cards of the same device light together: hovering 工坊's MacBook Pro node card outlines its client card too; focusing Mac mini's node card lights the hub card running on it; moving away puts them out
    await fresh("module=devices")
    lit = {}
    await pg.hover("[data-card='node:mbp']")
    lit["hover node:mbp"] = await pg.evaluate(LIT)
    await pg.locator("[data-domain-frame='studio'] [data-card='client:iphone']").hover()
    lit["hover client:iphone"] = await pg.evaluate(LIT)
    await pg.mouse.move(400, 790)
    lit["away"] = await pg.evaluate(LIT)
    await pg.locator("[data-card='node:mini']").focus()
    lit["focus node:mini"] = await pg.evaluate(LIT)
    ok(
        "D93 cards of the same device light together: hovering the MacBook Pro node card lights its client card too; the iPhone lights only itself; moving away puts them out; focusing Mac mini's node card lights the hub card too",
        lit == {"hover node:mbp": ["node:mbp", "client:mbp"], "hover client:iphone": ["client:iphone"], "away": [], "focus node:mini": ["node:mini", "hub:mini"]},
        lit,
    )

    # D94 the drawer's bottom red items: Leave, Remove and Revoke each pop one confirmation (focus on Cancel, Esc cancels); revoking the iPad sends one client/revoke, its card gone, the drawer closed; this device's client card has no Revoke
    await fresh("module=devices")
    await open_card("hub:mini")
    leave = await ask("退出工坊")
    await pg.keyboard.press("Escape")
    await still(pg)
    kept = await pg.evaluate(DRAWER)
    await open_card("node:mini")
    remove = await ask("移除节点")
    await pg.keyboard.press("Escape")
    await still(pg)
    await open_card("client:mbp")
    own_revoke = await pg.locator("[data-drawer] [data-danger]").count()
    await open_card("client:ipad")
    revoke = await ask("撤销配对")
    await answer("撤销配对")
    await still(pg)
    revoked = (await log("client/revoke"), await pg.evaluate(DRAWER), await pg.locator("[data-card='client:ipad']").count())
    ok(
        "D94 Leave “工坊”, Remove Node “Mac mini” and Revoke iPad each pop one confirmation (red action, focus on Cancel), Esc cancels and the drawer stays; this device's MacBook Pro has no Revoke; revoking the iPad sends one client/revoke, its card gone, the drawer closed",
        leave is not None and "退出「工坊」？" in leave["text"] and "退出后需重新配对" in leave["text"] and leave["focus"] == "取消" and leave["red"]
        and kept == "hub:mini"
        and remove is not None and "移除节点「Mac mini」？" in remove["text"] and "移除后需重新安装" in remove["text"] and remove["focus"] == "取消"
        and own_revoke == 0
        and revoke is not None and "撤销 iPad 的配对？" in revoke["text"]
        and revoked == ([{"action": "client/revoke", "domain": "studio", "machine": "ipad"}], None, 0),
        (leave, kept, remove, own_revoke, revoke, revoked),
    )

    # D95 renaming and backing up now: the pencil beside the hub's name renames in place, Return sending one domain/rename and the frame head following; the backup page's “Back up” sends one backup/run, the button not clickable while running
    await fresh("module=devices&still")
    await open_card("hub:mini")
    await button("重命名", "[data-drawer] [data-name-row]")
    field = pg.locator("[data-drawer] [data-name-row] input[aria-label='重命名']")
    if await field.count() == 1:
        await field.fill("工作室")
        await field.press("Enter")
        await settled(pg)
    renamed = (await log("domain/rename"), await pg.evaluate("__frame().querySelector('[data-frame-head] h1').textContent.trim()"))
    await open_card("hub:mini", "backup")
    await button("备份")
    backed = (await log("backup/run"), await pg.locator("[data-drawer]").get_by_role("button", name="正在备份").is_disabled())
    ok(
        "D95 the hub's pencil renames in place to 工作室: sends one domain/rename and the frame head follows; the backup page's “Back up” sends one backup/run and the button becomes “Backing up”, not clickable",
        renamed == ([{"action": "domain/rename", "domain": "studio", "name": "工作室"}], "工作室")
        and backed == ([{"action": "backup/run", "domain": "studio"}], True),
        (renamed, backed),
    )

    # D96 when a card grows taller (a rename wrapping to two lines) the lines follow it: other cards in the same column move, and their line ends reach the card's center too, not staying at the old position
    await fresh("module=devices", 1600, 900)
    await open_card("client:iphone")
    await button("重命名", "[data-drawer] [data-name-row]")
    field = pg.locator("[data-drawer] [data-name-row] input[aria-label='重命名']")
    if await field.count() == 1:
        await field.fill("测试用的那台 iPhone，名字长到卡上要换成两行")
        await field.press("Enter")
        await settled(pg)
    await pg.keyboard.press("Escape")
    await settled(pg)
    ends = await pg.evaluate(
        """(() => { const svg = __frame().querySelector('[data-topology] svg').getBoundingClientRect();
          return [...__frame().querySelectorAll('[data-wire]')].map((w) => {
            const c = __frame().querySelector(`[data-card="${w.dataset.wire}"]`).getBoundingClientRect();
            const a = w.getPointAtLength(0), b = w.getPointAtLength(w.getTotalLength());
            const side = [a, b].find((p) => Math.abs(p.x + svg.left - c.left) <= 1 || Math.abs(p.x + svg.left - c.right) <= 1);
            return [w.dataset.wire, side ? Math.round(side.y + svg.top - (c.top + c.height / 2)) : null, Math.round(c.height)]; }); })()"""
    )
    wrapped = await pg.evaluate("__frame().querySelector('[data-card=\"client:iphone\"]').getBoundingClientRect().height > __frame().querySelector('[data-card=\"client:ipad\"]').getBoundingClientRect().height")
    ok(
        "D96 after the iPhone's long name wraps to two lines, every line's card end is at the card's center (within ≤ 1), the MacBook Pro and iPad in the same column not staying at the old position",
        wrapped and len(ends) == 5 and all(dy is not None and abs(dy) <= 1 for _, dy, _ in ends),
        (wrapped, ends),
    )

    ok("D devices module page has no errors", not pg.errors, pg.errors)
    await pg.close()


async def main() -> int:
    results = []

    def ok(name, cond, info=""):
        results.append(bool(cond))
        print(("PASS " if cond else "FAIL ") + name + (f" · {info}" if info and not cond else ""))

    with desktop_server() as desktop_url:
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            await desktop(browser, desktop_url, ok)
            await browser.close()
    print(f"\n{sum(results)}/{len(results)} PASS")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
