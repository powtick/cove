"""Interaction regressions of the desktop renderer. Each one maps to a settled rule or a problem reproduced once; the evidence
is the sample mode's action log (one entry per action that would be sent to the hub: action, session, device, options), not only
the final screen.

Usage: python3 design/checks/regress.py (starts Vite itself, see harness.py). Passes only when every check is PASS.
To prove a check catches the problem: temporarily remove the matching implementation and rerun; that check should FAIL (the report
notes the one time this was done).
"""

import asyncio
import json
import re
import sys
import traceback

import send
import app_update
import devices
import files
import file_preview
import pairing
import projects
import navigation
import agent_name
import task_form
import desktop_commands
import desktop_layout
import desktop_motion
import desktop_background
import desktop_background_states
import desktop_error_place
import desktop_stream_v9
import desktop_process_groups
import desktop_close_wait
import desktop_surfaces
import desktop_process
import diff_expand
import desktop_rows
import desktop_terminal
import project_import
import project_drag
import project_tree
import models
import quality
import row_contrast
from harness import ST, PNG, model_menu, choose_model, appeared, freeze_clock, open_desktop, open_groups, OVERSIZE_FILES, ROOT, desktop_server, settled, still, written
from playwright.async_api import async_playwright
from playwright.async_api import expect as expect_ui


# Retired words on the page: text (hidden menus too), screen-reader names, tooltips. Feedback 11: a device is a 「设备」;
# the session state names (2026-12-06): 待处理, 待查看, 已完成, 运行中 — not 需要你 / 等你, 做完未看, 做完, 工作中.
# 做完 only counts as a whole label (sample transcripts may say it in passing).
RETIRED_JS = """(() => {
  const attrs = [...document.querySelectorAll('[aria-label],[title],[placeholder],[alt]')]
    .flatMap((e) => ['aria-label', 'title', 'placeholder', 'alt'].map((a) => e.getAttribute(a) || ''));
  const all = document.body.textContent + '\\n' + attrs.join('\\n');
  const hits = [];
  for (const word of ['机器', '需要你', '等你', '做完未看', '工作中'])
    for (let i = all.indexOf(word); i >= 0; i = all.indexOf(word, i + 1)) hits.push(all.slice(Math.max(0, i - 12), i + 14).replace(/\\s+/g, ' '));
  const leaves = [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0).map((e) => e.textContent.trim());
  for (const label of [...leaves, ...attrs.map((a) => a.trim())]) if (label === '做完') hits.push(label);
  return hits;
})()"""

results: list[tuple[str, bool, str]] = []


def ok(name: str, cond, info="") -> None:
    results.append((name, bool(cond), str(info)))
    status = "PASS" if cond else "FAIL"
    detail = f" · {info}" if info and not cond else ""
    print(f"[{len(results)}] {status} {name}{detail}", flush=True)


# ---------------------------------------------------------------- desktop

# An answered card on its way out (motion "Question card leaving after answering"): the bottom area's height with the leaving held at its
# start, middle and end (paused, so nothing waits on the clock), then let go. No such animation: an empty list.
CARD_LEAVE_PAUSE = ".card-leave { animation-play-state: paused !important; }"
CARD_LEAVING = """(sel) => {
  const area = document.querySelector(sel);
  const anims = document.getAnimations().filter((a) => a.animationName === 'card-leave');
  const heights = [];
  for (const t of anims.length ? [0, 75, 150] : []) {
    for (const a of anims) a.currentTime = t;
    heights.push(Math.round(area.getBoundingClientRect().height));
  }
  for (const a of anims) a.finish();
  return heights;
}"""
AREA_HEIGHT = "(sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height)"


def closes_over(seen) -> bool:
    """The area goes from where it was to where it ends, getting shorter all the way (not held, then a jump)."""
    before, heights, after = seen
    return len(heights) == 3 and heights[0] == before and heights[0] > heights[1] > heights[2] and heights[2] == after


SESSION_ROWS = "[...document.querySelectorAll('#session-tree [data-row-key^=\"s:\"]')].map(e => e.dataset.rowKey)"

# A line another session's agent left (components §6 "Operated by another session"): its text, how many lines it takes, any of its
# text cut off (scrolled out of its box), and whether the icon sits on the first line.
OP_LINE = """(sel) => {
  const line = document.querySelector(sel);
  if (!line) return null;
  const icon = line.querySelector('svg').getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(line);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0);
  const tops = [...new Set(rects.map((r) => Math.round(r.top)))].sort((a, b) => a - b);
  const lineHeight = parseFloat(getComputedStyle(line).lineHeight);
  return {
    text: line.textContent.trim(),
    lines: Math.round(line.getBoundingClientRect().height / lineHeight),
    clipped: [...line.querySelectorAll('span')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').map((e) => e.textContent),
    iconOnFirst: icon.bottom <= tops[0] + lineHeight + 1,
  };
}"""

# Where each level of the sidebar starts, how big and heavy its text is, and whether any hairline
# runs down the tree (a guide line).
TREE_LEVELS = """(() => {
  const tree = document.getElementById('session-tree');
  const repo = tree.querySelector('[role=treeitem][aria-level="1"]');
  const branch = [...tree.querySelectorAll('[role=treeitem][aria-level="2"][aria-expanded="true"]')][0];
  const session = tree.querySelector('[role=treeitem][aria-level="3"]');
  const look = (el) => { const cs = getComputedStyle(el); return { size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), color: cs.color }; };
  const turned = (svg) => { const cs = getComputedStyle(svg); return cs.transform !== 'none' || (cs.rotate || 'none') !== 'none'; };
  const icon = (row) => { const svg = row.querySelector('svg'); return { name: [...svg.classList].find((c) => c.startsWith('lucide-')), turned: turned(svg) }; };
  const collapsed = tree.querySelector('[role=treeitem][aria-level="2"][aria-expanded="false"]');
  const text = (row) => { const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.textContent.trim() ? 1 : 3 }); const n = w.nextNode(); const r = document.createRange(); r.selectNodeContents(n); return { el: n.parentElement, x: r.getBoundingClientRect().left }; };
  const left = (el) => Math.round(el.getBoundingClientRect().left);
  const lines = [...tree.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.width <= 1.5 && r.height >= 16; }).length;
  return {
    repo: { x: left(repo.querySelector('svg')), folder: left(repo.querySelector('.lucide-folder')), ...look(text(repo).el), icon: icon(repo) },
    branch: { x: left(branch.querySelector('svg')), ...look(text(branch).el), icon: icon(branch), height: Math.round(branch.getBoundingClientRect().height) },
    collapsed: collapsed && icon(collapsed),
    branchName: Math.round(text(branch).x),
    session: { x: left(session.querySelector('.mark')), ...look(text(session).el), height: Math.round(session.getBoundingClientRect().height) },
    sessionColors: [...new Set([...tree.querySelectorAll('[role=treeitem][aria-level="3"]')].map((row) => look(text(row).el).color))],
    branchIcons: document.querySelectorAll('#root .lucide-git-branch, #root .lucide-git-branch-plus, #root .lucide-folder-git-2').length,
    lines,
  };
})()"""

# Font sizes of every visible piece of text in the window (the terminal face keeps its own), with a few samples each.
TYPE_SCAN = """(() => {
  const sizes = {};
  const w = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || el.closest('.xterm')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
    // Headings inside the agent's Markdown have their own scale (foundations §Type "Conversation body"): counted apart.
    const key = el.closest('.md :is(h1, h2, h3, h4, h5, h6)') ? `md-heading ${cs.fontSize}` : cs.fontSize;
    (sizes[key] ||= []).push(n.textContent.trim().slice(0, 16));
  }
  return Object.fromEntries(Object.entries(sizes).map(([k, v]) => [k, v.slice(0, 4)]));
})()"""

# The icon rail (feedback 6): its module buttons (36 square, 18 icons or the avatar, tooltip = name), their dots,
# the domain mark on top (modules §1 "Domains", only with two domains or more), the marks under the hairline when the
# sidebar is folded, and which other navigation (the sidebar) is on screen.
RAIL = """(() => {
  const rail = document.querySelector('nav[aria-label="模块"]');
  const others = [...document.querySelectorAll('nav')].filter((n) => n !== rail).map((n) => n.getAttribute('aria-label'));
  if (!rail) return { rail: null, sidebar: others };
  const box = (el) => el.getBoundingClientRect();
  const item = (b) => {
    const glyph = b.querySelector('svg, [data-avatar], [data-domain-mark]');
    return {
      label: b.getAttribute('aria-label'), title: b.title, current: b.getAttribute('aria-current'),
      bg: getComputedStyle(b).backgroundColor, w: Math.round(box(b).width), h: Math.round(box(b).height),
      icon: glyph ? Math.round(box(glyph).width) : null, avatar: b.querySelector('[data-avatar]')?.textContent ?? null,
      dot: b.querySelector('.rail-dot')?.dataset.attention ?? null,
    };
  };
  const buttons = [...rail.querySelectorAll('button')].filter((b) => !b.closest('section'));
  const domain = buttons.find((b) => b.querySelector('[data-domain-mark]'));
  const marks = [...rail.querySelectorAll('section button')];
  return {
    rail: { left: Math.round(box(rail).left), width: Math.round(box(rail).width) },
    domain: domain ? { ...item(domain), text: domain.querySelector('[data-domain-mark]').textContent, faded: domain.querySelector('[data-domain-mark]').classList.contains('faded') } : null,
    items: buttons.filter((b) => b !== domain).map(item),
    marks: marks.filter((b) => b.querySelector('.mark')).map((b) => ({ title: b.title, attention: b.querySelector('.rail-dot')?.dataset.attention ?? null })),
    more: marks.map((b) => b.textContent.trim()).filter((x) => x.startsWith('+')),
    sidebar: others,
  };
})()"""

# The computed color of a CSS color expression.
COLOR_OF = "(() => {{ const p = document.createElement('i'); p.style.color = '{}'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; }})()"

# A form's choice field (feedback 3 §3; question cards use numbered rows instead): fill and outline of the chosen and an unchosen one, and the mark's color.
OPTION_LOOK = """(() => {
  const all = [...document.querySelectorAll('.bottom-area [data-choice]')];
  const on = all.find((b) => b.getAttribute('aria-checked') === 'true');
  const off = all.find((b) => b.getAttribute('aria-checked') === 'false');
  return {
    checkedBg: getComputedStyle(on).backgroundColor,
    checkedRing: getComputedStyle(on).boxShadow,
    otherRing: getComputedStyle(off).boxShadow,
    mark: getComputedStyle(on.querySelector('.choice-mark')).backgroundColor,
  };
})()"""

# Elements outside switches drawn in the system accent (background, text, border or ring).
SYSTEM_SCAN = """(() => {
  const p = document.createElement('i'); p.style.color = 'var(--color-system-accent)'; document.body.append(p);
  const accent = getComputedStyle(p).color; p.remove();
  return [...document.querySelectorAll('body *')].filter((el) => !el.closest('.switch')).filter((el) => {
    const cs = getComputedStyle(el);
    return [cs.backgroundColor, cs.color, cs.borderTopColor, cs.outlineColor].includes(accent) || cs.boxShadow.includes(accent);
  }).map((el) => (el.className.toString() || el.tagName).slice(0, 40));
})()"""

# The preload bridge as the Electron app has it, with the OS accent pink; window.__accent(color) is the OS changing it.
FAKE_ELECTRON = """window.cove = {
  os: 'darwin', windowAction() {}, setNavigation() {}, setLaunchAtLogin: async () => {},
  onOpenUrl: () => () => {}, onOpenNotice: () => () => {}, onCommand: () => () => {},
  onAccentColor: (handler) => { window.__accent = handler; handler('#FF2D55'); return () => {}; },
  update: {
    onState: (handler) => { handler({ kind: 'none', required: false }); return () => {}; },
    check: async () => ({ kind: 'none', required: false }),
    dismissPairing: async () => {},
    start: async () => {},
    install: async () => {},
  },
};"""


# Feedback 4's card: its box against the input box's, every amber thing on the page that is not a status dot, and the card's type.
CARD_LOOK = """(() => {
  const area = document.querySelector('.bottom-area');
  const card = area.querySelector('.ask-card');
  const box = area.querySelector('textarea').closest('.rounded-composer');
  const a = card.getBoundingClientRect(), b = box.getBoundingClientRect();
  const probe = document.createElement('i'); probe.style.color = 'var(--color-wait)'; document.body.append(probe);
  const wait = getComputedStyle(probe).color; probe.remove();
  const amber = [...document.querySelectorAll('body *')].filter((el) => !el.closest('.dot')).filter((el) => {
    const cs = getComputedStyle(el);
    const parts = [cs, getComputedStyle(el, '::before'), getComputedStyle(el, '::after')];
    return parts.some((p) => p.backgroundColor === wait || (parseFloat(p.borderLeftWidth) > 0 && p.borderLeftColor === wait) || p.boxShadow.includes(wait));
  }).map((el) => el.className.toString().slice(0, 40));
  const sizes = [...card.querySelectorAll('*')].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())).map((el) => parseFloat(getComputedStyle(el).fontSize));
  const cs = getComputedStyle(card);
  return { above: a.bottom <= b.top, gap: Math.round(b.top - a.bottom), sameWidth: Math.abs(a.width - b.width) < 1, radius: cs.borderTopLeftRadius, shadow: cs.boxShadow !== 'none', amber, biggest: Math.max(...sizes), head: sizes[0] };
})()"""


# The header shows the project and its device even if the project name is unique (components §1).
REPOS = """[...document.querySelectorAll('#session-tree [role=treeitem][aria-level="1"]')]
  .map(e => [e.dataset.rowKey, e.innerText])"""
LAB_PROJECTS = [["g:build-01/fieldnotes", "fieldnotes\nbuild-01"], ["g:studio/tidepool", "tidepool\nMac Studio"]]


async def notice_domain(browser, base):
    async with desktop_surfaces.scene(browser, base, "") as pg:
        sent = await pg.evaluate("window.coveDebug.log().length")
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'mini' }})")
        await pg.locator('[data-drawer="hub"]').wait_for()
        await pg.evaluate("window.coveDebug.notify('s14')")
        await pg.locator(".w-notice").click()
        await still(pg)
        assert not await pg.locator(".w-notice").count()
        assert await pg.evaluate(f"{ST}.domain === 'lab' && {ST}.detail.id === 's14' && {ST}.module === 'sessions' && !{ST}.drawer")
        assert await pg.evaluate(REPOS) == LAB_PROJECTS
        assert (await pg.evaluate(RAIL))["domain"]["text"] == "实"
        assert (await pg.evaluate("window.coveDebug.log()"))[sent:] == [{"action": "open", "session": "s14", "machine": "build-01", "face": "chat"}]


async def desktop(browser, base: str) -> None:
    pg = await open_desktop(browser, base)
    st = ST

    async def log(action=None):
        return await pg.evaluate(f"window.coveDebug.log().filter(x => {('x.action === ' + repr(action)) if action else 'true'})")

    async def fresh(query=""):
        nonlocal pg
        await pg.close()
        pg = await open_desktop(browser, base, query)

    async def ns_pick(project, checkout=None):
        """New-session page: "Project ⌄", then the project (a click: its main checkout) or, in the submenu its row opens, a checkout."""
        await pg.locator('main [aria-label="项目"]').click()
        row = pg.get_by_role("menuitem", name=project, exact=True)
        if checkout is None:
            await row.click()
        else:
            await row.hover()
            await pg.get_by_role("menuitem", name=checkout).click()
        await still(pg)

    # D1 the list keeps opening order: a state change doesn't move a row
    before = await pg.evaluate(SESSION_ROWS)
    await pg.evaluate("window.coveDebug.simulate('s04', 'asking'); window.coveDebug.simulate('s08', 'stopped'); window.coveDebug.simulate('s05', 'running')")
    await settled(pg)
    after = await pg.evaluate(SESSION_ROWS)
    ok("D1 needs-action, completed, and resumed sessions don't move rows", before == after and len(before) > 3, (before, after))

    # D2 a new session is appended at the end of its branch
    await pg.evaluate(f"{st}.create({{ machine: 'mini', repo: 'harbor', branch: 'fix/retry-backoff', agent: 'claude' }}, '新的一条')")
    await settled(pg)
    snap = await pg.evaluate(f"{st}.snap")
    new_id = [s["id"] for s in snap["sessions"] if s["title"] == "新的一条"]
    await pg.evaluate(f"{st}.setExpanded('mini/harbor/fix/retry-backoff', true)")
    await settled(pg)
    rows = await pg.evaluate(SESSION_ROWS)
    same_branch = [s["id"] for s in snap["sessions"] if s["machine"] == "mini" and s["repo"] == "harbor" and s["branch"] == "fix/retry-backoff"]
    keys = [k for k in rows if k[2:] in same_branch]
    ok("D2 a new session is appended at the end of the branch", new_id and keys and keys[-1] == f"s:{new_id[0]}", keys)

    # D4 the card sits above the composer; with a card, send = queue; clicking an option answers at once, leaves a receipt, draft stays
    await fresh()
    await pg.evaluate(f"{st}.openSession('s10')")
    await settled(pg)
    order = await pg.evaluate("(() => { const a = document.querySelector('.bottom-area'); const card = a?.querySelector('.ask-card'); const box = a?.querySelector('textarea'); return !!(card && box && (card.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)); })()")
    ok("D4 the question card is in the bottom area, above the composer", order)
    box = pg.locator(".bottom-area textarea")
    await box.fill("先看一下现有的组件")
    queue_button = await pg.get_by_role("button", name="排队").count()
    await box.press("Enter")
    await settled(pg)
    queued = await log("queue")
    ok("D4 Return with a card queues, the card stays, nothing is answered", queue_button == 1 and len(queued) == 1 and len(await log("answer")) == 0 and await pg.locator(".bottom-area .ask-card").count() == 1, (queue_button, queued))
    await box.fill("草稿留着")
    await pg.locator(".bottom-area [data-choice]").first.click()
    await settled(pg)
    answers = await log("answer")
    conv = await pg.locator("main").inner_text() if await pg.locator("main").count() else await pg.inner_text("body")
    phase = await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's10').phase")
    ok("D4 a single single-choice question answers on click: one option_1, the session is running again", len(answers) == 1 and answers[0]["choice"] == "option_1" and phase == "running", answers)
    # The answered card fades and sinks away first (motion “Question card leaving after answering”).
    await still(pg)
    ok("D4 the card leaves, the receipt stays, the draft stays", await pg.locator(".bottom-area .ask-card").count() == 0 and "已选择「组件必填 label」" in conv and await box.input_value() == "草稿留着")

    # D5 multiple questions: one per page, a single-choice click goes to the next question, multiple choice uses “Next”, the last question's text is masked, one receipt after answering
    await pg.evaluate(f"{st}.openSession('s14')")
    await settled(pg)
    progress = await pg.locator(".bottom-area .ask-card").inner_text()
    await pg.locator(".bottom-area [data-choice]").first.click()
    await pg.locator(".bottom-area [data-choice]").nth(1).click()
    await pg.get_by_role("button", name="下一步").click()
    secret = pg.locator(".bottom-area .ask-card input")
    kind = await secret.get_attribute("type")
    await secret.fill("s3cret-token")
    await pg.get_by_role("button", name="提交").click()
    await settled(pg)
    answers = [a for a in await log("answer") if a["session"] == "s14"]
    ok("D5 multiple questions show progress, masked input is masked, submitted once", "1 / 3" in progress and kind == "password" and len(answers) == 1, (progress[:20], kind, answers))

    # D6 the scope of writing to config: confirmed in place in the card, focus on “Cancel”, no confirmation dialog
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await pg.locator(".bottom-area [data-choice]", has_text="这个仓库里都允许 git push").click()
    await settled(pg)
    card = await pg.locator(".bottom-area .ask-card").inner_text()
    focused = await pg.evaluate("document.activeElement?.textContent")
    dialogs = await pg.evaluate("document.querySelectorAll('[role=dialog], [role=alertdialog]').length")
    ok("D6 “Write to config: …” + Confirm / Cancel, focus on Cancel, no confirmation dialog", "写入配置：这个仓库里都允许 git push" in card and focused == "取消" and dialogs == 0, (card, focused))
    await pg.get_by_role("button", name="确认").click()
    answers = [a for a in await log("answer") if a["session"] == "s01"]
    ok("D6 only Confirm sends allow_persist", [a["choice"] for a in answers] == ["allow_persist"], answers)

    # D7 “/” lists commands
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    box = pg.locator(".bottom-area textarea")
    await box.fill("/")
    ok("D7 typing “/” in the composer lists slash commands", await pg.locator("[role=listbox] [role=option]").count() >= 3)

    # D8 the draft survives switching surfaces
    await box.fill("这段别丢")
    await pg.get_by_role("radio", name="终端").click()
    await settled(pg)
    await pg.get_by_role("radio", name="对话").click()
    await settled(pg)
    ok("D8 switching to the terminal and back keeps the draft", await pg.locator(".bottom-area textarea").input_value() == "这段别丢")

    # D9 a finished turn folds its tool rows into “Worked for …”, expanding only on click
    fold = pg.locator("button[aria-expanded]", has_text="用时").first
    closed = await fold.get_attribute("aria-expanded")
    await fold.click()
    ok("D9 a finished turn folds its tool rows, a click expands them", closed == "false" and await fold.get_attribute("aria-expanded") == "true")

    # D10 opening a plan awaiting approval: a wide window opens the reader automatically
    await pg.set_viewport_size({"width": 1440, "height": 800})
    await still(pg)
    await pg.evaluate(f"{st}.openSession('s07')")
    await settled(pg)
    reader = await pg.evaluate(f"{st}.reader")
    ok("D10 a plan awaiting approval opens in the right panel automatically", reader and reader["kind"] == "plan", reader)

    await pg.set_viewport_size({"width": 1280, "height": 800})
    # D11 closing a session asks nothing
    await pg.click("[data-row-key='s:s04']", button="right")
    await pg.get_by_role("menuitem", name="关闭会话").click()
    await settled(pg)
    dialogs = await pg.evaluate("document.querySelectorAll('[role=dialog], [role=alertdialog]').length")
    archived = await pg.evaluate(f"{st}.snap.archived.some(s => s.id === 's04')")
    ok("D11 Close Session archives directly, no confirmation dialog", archived and dialogs == 0)

    # D90 archive wording (components §5, §7): the bottom row writes when it was closed (just closed: “Closed just now”, the sample one closed 12-04: “Closed yesterday”) and “Resume Session”;
    # the session menu's red item is “Close Session”, an archived session's menu only has “Resume Session”
    async def closed_bar(sid):
        await pg.evaluate(f"{st}.openSession('{sid}')")
        await still(pg)
        return await pg.evaluate("(() => { const b = document.querySelector('.bottom-area'); return b && [b.querySelector('span:not([class])')?.textContent, [...b.querySelectorAll('button')].map((x) => x.textContent.trim())]; })()")

    async def more_menu():
        await pg.locator("main header [aria-label='更多']").click()
        await appeared(pg, "[role=menu]")
        items = await pg.locator("[role=menuitem]").all_inner_texts()
        await pg.keyboard.press("Escape")
        await still(pg)
        return [x.strip() for x in items]

    bars = (await closed_bar("s04"), await closed_bar("a01"))
    archived_menu = await more_menu()
    await pg.evaluate(f"{st}.openSession('s02')")
    await still(pg)
    live_menu = await more_menu()
    ok(
        "D90 the archive bottom writes “Closed just now” / “Closed yesterday” + “Resume Session”; the session menu's red item is “Close Session”, an archived session's menu only has “Resume Session”",
        bars == (["刚刚关闭", ["恢复会话"]], ["昨天关闭", ["恢复会话"]]) and archived_menu == ["恢复会话"] and live_menu[-1].startswith("关闭会话"),
        (bars, archived_menu, live_menu),
    )

    # D12 rewind previews in place first: marks the affected turns, Cancel sends nothing; Confirm sends once, the later turns are gone, the session idle
    await fresh()
    await pg.evaluate(f"{st}.openSession('s07')")
    await settled(pg)
    turns = await pg.locator("[data-turn]").count()
    await pg.hover("[data-turn='0'] .rounded-bubble")
    await pg.get_by_role("button", name="回退到此处").first.click()
    faded = await pg.locator("[data-turn].affected").count()
    await pg.locator(".bottom-area").get_by_role("button", name="取消").click()
    after_cancel = (await pg.locator("[data-turn].affected").count(), len(await log("rewind")), await pg.locator("[data-turn]").count())
    await pg.hover("[data-turn='0'] .rounded-bubble")
    await pg.get_by_role("button", name="回退到此处").first.click()
    await pg.locator(".bottom-area").get_by_role("button", name="回退", exact=True).click()
    await settled(pg)
    rewinds = await log("rewind")
    phase = await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's07').phase")
    ok(
        "D12 rewind: previews first (later turns fade), Cancel sends nothing, Confirm sends once",
        turns > 1 and faded == turns - 1 and after_cancel == (0, 0, turns) and [r.get("turn") for r in rewinds] == [0] and await pg.locator("[data-turn]").count() == 1 and phase == "stopped",
        (turns, faded, after_cancel, rewinds, phase),
    )

    # D13 device offline (states §2): the state is unknown, no card is shown; the composer folds into a one-row narrow strip, greyed, that sentence is its placeholder, the send button's place is empty (retrying an offline device is useless);
    # with a draft it folds too, the strip holds only that sentence, the draft is kept; once reconnected it expands back, the draft still there; no ＋ and no pill
    await fresh("conn=machine")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    box = pg.locator(".bottom-area textarea")
    empty = {
        "placeholder": await box.get_attribute("placeholder") if await box.count() == 1 else None,
        "disabled": await box.count() == 1 and await box.is_disabled(),
        "cards": await pg.locator(".bottom-area .ask-card").count(),
        "attach": await pg.get_by_role("button", name="添加附件").count(),
        "buttons": await pg.locator(".bottom-area button").count(),
    }
    ok(
        "D13 device offline, empty draft: the composer is greyed, the placeholder writes “Mac mini is offline. Messages can be sent once it reconnects.”, no cards, ＋, pill or send",
        empty == {"placeholder": "Mac mini 离线，恢复连接后可发送", "disabled": True, "cards": 0, "attach": 0, "buttons": 0},
        empty,
    )
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator(".bottom-area textarea").fill("离线也留着")
    box_state = (
        "(() => { const ta = document.querySelector('main .bottom-area .composer-block textarea'); const box = ta?.parentElement?.parentElement;"
        " return box && { h: Math.round(box.getBoundingClientRect().height), value: ta.value, placeholder: ta.placeholder, disabled: ta.disabled }; })()"
    )
    await still(pg)
    before_strip = await pg.evaluate(box_state)
    await pg.evaluate(f"{st}.setConnection('machine')")
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === true")
    await still(pg)
    folded = await pg.evaluate(box_state)
    await pg.evaluate(f"{st}.setConnection('sample')")
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === false")
    await still(pg)
    opened = await pg.evaluate(box_state)
    line = json.loads((ROOT / "design/tokens/tokens.json").read_text())["size"]["desktop"]["composer-line"]
    ok(
        "D13 device offline, with a draft: the composer folds into a one-row narrow strip holding only “Mac mini is offline. Messages can be sent once it reconnects.”, the draft hidden; once reconnected it expands back, the draft “离线也留着” still there and editable",
        folded == {"h": line, "value": "", "placeholder": "Mac mini 离线，恢复连接后可发送", "disabled": True}
        and opened is not None and opened == before_strip and opened["value"] == "离线也留着" and not opened["disabled"] and opened["h"] > line,
        (before_strip, folded, opened),
    )

    # D67 folding to a strip also folds the slash command list with the draft (states §2): type “/”, the command list is open, after the device goes offline and the strip folds no command list hangs above it
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator(".bottom-area textarea").fill("/")
    listed = await pg.locator("[role=listbox]").count()
    await pg.evaluate(f"{st}.setConnection('machine')")
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === true")
    on_strip = await pg.locator("[role=listbox]").count()
    ok("D67 a folded strip doesn't hang the slash command list: present after typing “/”, gone after folding", (listed, on_strip) == (1, 0), (listed, on_strip))

    # D68 sending to an offline device, sending during the grace period (states §1, §2, the hub doesn't queue for an offline device): sent while the device is offline and not yet folded, it fails at once, the reason says the device is offline,
    # and no send is logged; only a disconnected hub waits: sent during the grace period it shows at once, connects after switching to another session, then logs one send and that session starts running;
    # grace period over without connecting it becomes unsent (the hub didn't respond); while unreachable an unsent one has only “Delete”, once connected “Resend” comes back
    unsent_state = """() => {
        const m = [...document.querySelectorAll('main [data-unsent]')].at(-1);
        const line = m?.querySelector('[data-send-failure]');
        return m && { title: line?.querySelector('[role=status]')?.textContent,
          buttons: [...line.querySelectorAll('button')].map(b=>b.textContent.trim()) };
    }"""
    phase_of = "(id) => window.coveDebug.state().snap.sessions.find((x) => x.id === id).phase"
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator(".bottom-area textarea").fill("发给离线的设备")
    await pg.evaluate(f"{st}.setConnection('machine')")
    await pg.locator(".bottom-area textarea").press("Enter")
    await settled(pg)
    off = {"sends": len(await log("send")), "phase": await pg.evaluate(phase_of, "s04"), "unsent": await pg.evaluate(unsent_state)}
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === true")
    await pg.locator("main [data-unsent] .text-chat").last.click(button="right")
    menu = await pg.get_by_role("menuitem").all_inner_texts() if await appeared(pg, "[role=menu]") else None
    await pg.keyboard.press("Escape")
    await still(pg)
    failed = pg.locator("main [data-unsent]").last
    await failed.locator(".text-chat").hover()
    icons = await failed.locator("[data-message-actions] button").evaluate_all("bs=>bs.map(b=>b.ariaLabel)")
    ok(
        "D68 sent while the device is offline fails at once: reason “Couldn't send: Mac mini is offline”, no send logged, session doesn't start; the right-click menu has only “Delete”, hover shows copy and delete",
        off == {"sends": 0, "phase": "stopped", "unsent": {"title": "没发出：Mac mini 离线", "buttons": ["详情"]}} and menu == ["删除"] and icons == ["复制", "删除"],
        (off, menu, icons),
    )
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.evaluate(f"{st}.setConnection('hub')")
    await pg.locator(".bottom-area textarea").fill("静默期里发的")
    await pg.locator(".bottom-area textarea").press("Enter")
    await settled(pg)
    pending_label = pg.locator("main").get_by_text(re.compile("正在发送|发送中"))
    waiting = (len(await log("send")), await pending_label.count(), await pg.evaluate(phase_of, "s04"), await pg.get_by_text("静默期里发的", exact=True).count())
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await pg.evaluate(f"{st}.setConnection('sample')")
    await settled(pg)
    back = (len(await log("send")), await pg.evaluate(phase_of, "s04"))
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    sending = await pending_label.count()
    ok(
        "D68 during the grace period it shows at once, no “Sending” or “Sending…” written and no send logged; connects while in another session, logs one send and that session starts running, one message on return",
        waiting == (0, 0, "stopped", 1) and back == (1, "running") and sending == 0 and await pg.get_by_text("静默期里发的", exact=True).count() == 1,
        (waiting, back, sending),
    )
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.evaluate(f"{st}.setConnection('hub')")
    await pg.locator(".bottom-area textarea").fill("等不到中枢")
    await pg.locator(".bottom-area textarea").press("Enter")
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === true", timeout=15000)
    expired = (len(await log("send")), await pg.evaluate(unsent_state))
    await pg.evaluate(f"{st}.setConnection('sample')")
    await pg.wait_for_function("document.querySelector('.bottom-area textarea')?.disabled === false")
    again = await pg.evaluate(unsent_state)
    ok(
        "D68 grace period over without connecting: becomes unsent “Couldn't send: the hub didn't respond”, no send logged, no “Resend” while unreachable; after connecting “Resend” comes back",
        expired == (0, {"title": "没发出：中枢没有回应", "buttons": ["详情"]}) and again == {"title": "没发出：中枢没有回应", "buttons": ["重发", "详情"]},
        (expired, again),
    )

    # D69 images in a reply (foundations §Type “Conversation body”): an image carried with the reply itself (data:) is drawn as a thumbnail; a web image is only written as a link and not loaded
    PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
    await fresh()
    asked = []
    pg.on("request", lambda r: asked.append(r.url) if "example.invalid" in r.url else None)
    reply = f"![远程的图](https://example.invalid/chart.png?q=secret) 和 ![内嵌的图]({PIXEL})"
    await pg.evaluate(
        "(md) => import('/src/detail/extras.ts').then((m) => m.useExtras.setState((s) => ({ sent: { ...s.sent, s06: [...(s.sent.s06 ?? []),"
        " { from: { kind: 'you', device: 'Mac', at: window.coveDebug.state().snap.now }, text: '画张图', reply: [{ md }] }] } })))",
        reply,
    )
    await pg.evaluate(f"{st}.openSession('s06')")
    await settled(pg)
    pictures = await pg.evaluate(
        "(() => { const md = [...document.querySelectorAll('main .md')].at(-1); return md && { imgs: [...md.querySelectorAll('img')].map((i) => i.src.slice(0, 11)),"
        " links: [...md.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]) }; })()"
    )
    ok(
        "D69 a web image in a reply is only written as a link and not loaded; an image carried with the reply is drawn as a thumbnail",
        pictures == {"imgs": ["data:image/"], "links": [["远程的图", "https://example.invalid/chart.png?q=secret"]]} and asked == [],
        (pictures, asked),
    )

    # D70 code blocks don't flash while streaming (foundations §Type “Conversation body”): once colored, every new segment keeps the existing colors and appends the new text, never falling back to plain and coloring again
    await fresh()
    put = (
        "(stream) => import('/src/detail/extras.ts').then((m) => m.useExtras.setState((s) => ({ sent: { ...s.sent,"
        " s08: [{ from: { kind: 'you', device: 'Mac', at: window.coveDebug.state().snap.now }, text: '写段代码', stream }] } })))"
    )
    await pg.evaluate(f"{st}.openSession('s08')")
    code = "```ts\nconst a = 1;\n"
    await pg.evaluate(put, code)
    colored = await appeared(pg, "main [data-lang=ts] code span")
    await pg.evaluate(
        "() => { const code = document.querySelector('main [data-lang=ts] code'); window.__plain = 0;"
        " new MutationObserver(() => { const c = document.querySelector('main [data-lang=ts] code'); if (c && !c.querySelector('span')) window.__plain += 1; })"
        ".observe(code.closest('.md'), { subtree: true, childList: true, characterData: true }); }"
    )
    for line in ("const b = 2;", "const c = a + b;", "export { c };"):
        code += line + "\n"
        await pg.evaluate(put, code)
        await settled(pg)
    await pg.wait_for_function("document.querySelector('main [data-lang=ts] code')?.textContent.includes('export { c };')")
    flashes = await pg.evaluate("window.__plain")
    ok("D70 a code block colored during streaming never falls back to plain: colors stay with every segment, new text shows", colored and flashes == 0, (colored, flashes))

    # D71 question card leaving after answering (motion “Question card leaving after answering”): as the card fades out and sinks, the bottom area's height follows all the way to the no-card height (not propping up and jumping at the end);
    # with Reduce Motion there's no such animation, it is the no-card height directly
    leaving = {}
    for motion in ("no-preference", "reduce"):
        lp = await open_desktop(browser, base)
        await lp.emulate_media(reduced_motion=motion)
        await lp.evaluate(f"{st}.openSession('s10')")
        await still(lp)
        await lp.add_style_tag(content=CARD_LEAVE_PAUSE)
        before = await lp.evaluate(AREA_HEIGHT, ".bottom-area")
        await lp.locator(".bottom-area [data-choice]").first.click()
        heights = await lp.evaluate(CARD_LEAVING, ".bottom-area")
        await still(lp)
        leaving[motion] = (before, heights, await lp.evaluate(AREA_HEIGHT, ".bottom-area"))
        await lp.close()
    ok(
        "D71 card leaving after answering: the bottom area's height goes from the with-card height down to the no-card height; with Reduce Motion there's no animation and it's already folded",
        closes_over(leaving["no-preference"]) and leaving["reduce"][1] == [] and leaving["reduce"][2] < leaving["reduce"][0],
        leaving,
    )

    # D72 pointer (foundations §Pointer, correction 2026-12-10): everything clickable is a pointing hand (buttons, pills, the attach ＋, menu items, tree rows, links), a disabled button is an arrow,
    # text input is an I-beam, the splitter is a resize
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    cursor = "(sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).cursor : null; }"
    cursors = {
        name: await pg.evaluate(cursor, sel)
        for name, sel in (
            ("button", "nav button"),
            ("pill", 'main [aria-label="模型"]'),
            ("attach", "main label:has(input[type=file])"),
            ("row", "#session-tree [role=treeitem]"),
            ("link", "main .md a[href]"),
            ("disabled", "main button:disabled"),
            ("input", "main textarea"),
            ("resize", "[role=separator]"),
        )
    }
    await pg.click("#session-tree [data-row-key^='s:']", button="right")
    await appeared(pg, "[role=menu] [role=menuitem]")
    cursors["menuitem"] = await pg.evaluate(cursor, "[role=menu] [role=menuitem]")
    await pg.keyboard.press("Escape")
    ok(
        "D72 pointer: buttons, pills, the attach ＋, tree rows, links and menu items are a hand, a disabled button an arrow, text input an I-beam, the splitter a resize",
        cursors
        == {"button": "pointer", "pill": "pointer", "attach": "pointer", "row": "pointer", "link": "pointer", "disabled": "default", "input": "text", "resize": "col-resize", "menuitem": "pointer"},
        cursors,
    )

    # D73 new session page (components §11, correction 2026-12-10): no big repository title (the project menu has only the one in the target row); device and project sit above the composer, outside it, with no hairline;
    # the middle holds the current agent's mark (monochrome) and “What should we do in {project}?”, the project name following the selection (a worktree writes its name), the mark following the agent,
    # the terminal being the terminal icon and “What should we run in {project}?”; the project name isn't a menu, hovering or focusing with the keyboard shows “device name · full path”; when the window is too short to fit it, the block isn't drawn
    await fresh()
    await pg.evaluate(f"{st}.newSession(null)")
    await settled(pg)
    hero = """(() => {
      const h = document.querySelector('main [data-hero]'), svg = h?.querySelector('svg'), p = h?.querySelector('p');
      const fills = svg ? [...svg.querySelectorAll('path[fill]')].map((x) => x.getAttribute('fill')) : [];
      return h && { agent: h.dataset.hero, text: p ? p.textContent : null, mono: fills.every((f) => f === 'currentColor'), logo: svg.innerHTML.length,
                    hidden: getComputedStyle(h).visibility === 'hidden' };
    })()"""
    bar = """(() => {
      const machine = document.querySelector('main [aria-label="设备"]'), block = document.querySelector('main .composer-block');
      const row = machine?.parentElement;
      return row && block && { outside: !block.contains(row), above: row.getBoundingClientRect().bottom <= block.getBoundingClientRect().top,
                               line: getComputedStyle(row).borderBottomWidth, folders: document.querySelectorAll('main [aria-label="项目"]').length };
    })()"""
    tip = "[...document.querySelectorAll('[role=tooltip], [data-side] > *')].map((x) => x.textContent.trim()).filter(Boolean)[0] ?? null"
    pg.set_default_timeout(5000)
    walked = None
    start = where = after_folder = after_codex = after_shell = hovered = focused = cramped = roomy = None
    try:
        start = (await pg.evaluate(hero), await pg.evaluate(bar))
        await ns_pick("harbor", "fix-retry-backoff")
        after_folder = await pg.evaluate(hero)
        await pg.locator('main [aria-label="agent"]').click()
        await pg.get_by_role("menuitem", name="Codex").click()
        await still(pg)
        after_codex = await pg.evaluate(hero)
        await pg.locator('main [aria-label="agent"]').click()
        await pg.get_by_role("menuitem", name="终端").click()
        await still(pg)
        after_shell = await pg.evaluate(hero)
        await pg.hover("main [data-hero] [data-hint]")
        hovered = await appeared(pg, "[role=tooltip], [data-side]") and await pg.evaluate(tip)
        await pg.mouse.move(1, 1)
        await appeared(pg, "[data-side]", gone=True)
        await pg.keyboard.press("Shift")
        await pg.focus("main [data-hero] [data-hint]")
        focused = await appeared(pg, "[role=tooltip], [data-side]") and await pg.evaluate(tip)
        where = await pg.evaluate("(() => { const el = document.querySelector('main [data-hero] [data-hint]'); return [el.tagName, el.getAttribute('role'), el.getAttribute('aria-haspopup')]; })()")
        await pg.set_viewport_size({"width": 1280, "height": 360})
        await settled(pg)
        cramped = await pg.evaluate(hero)
        await pg.set_viewport_size({"width": 1280, "height": 800})
        await settled(pg)
        roomy = await pg.evaluate(hero)
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    ok(
        "D73 new session page: no big repository title; device and project above the composer, outside it, no hairline; the middle holds Claude's monochrome mark and “What should we do in harbor?”;"
        "selecting the fix/retry-backoff worktree writes fix-retry-backoff in the sentence; switching to Codex switches the mark, the terminal says “What should we run in fix-retry-backoff?”;"
        "the project name isn't a menu, hover and keyboard focus both show “Mac mini · ~/code/harbor.worktrees/fix-retry-backoff”; not drawn when the window is too short, drawn again when it fits",
        walked is None
        and start[0] == {"agent": "claude", "text": "我们应该在 harbor 中做些什么？", "mono": True, "logo": start[0]["logo"], "hidden": False}
        and start[1] == {"outside": True, "above": True, "line": "0px", "folders": 1}
        and after_folder["text"] == "我们应该在 fix-retry-backoff 中做些什么？" and after_folder["agent"] == "claude"
        and after_codex["agent"] == "codex" and after_codex["mono"] and after_codex["logo"] != start[0]["logo"]
        and after_codex["text"] == "我们应该在 fix-retry-backoff 中做些什么？"
        and after_shell["agent"] == "shell" and after_shell["text"] == "在 fix-retry-backoff 中运行什么？"
        and hovered == focused == "Mac mini · ~/code/harbor.worktrees/fix-retry-backoff"
        and where == ["SPAN", None, None]
        and cramped["hidden"] and not roomy["hidden"],
        walked or (start, after_folder, after_codex, after_shell, hovered, focused, where, cramped, roomy),
    )

    # D80 the title menu and the title bar's ⋯ close on Esc (states §7 keyboard), focus returns to that button, not dropped onto the page: the keyboard continues from there
    await fresh()
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    escaped, header_menus = {}, {}
    for label in ("会话菜单", "更多"):
        await pg.locator(f"main header [aria-label='{label}']").click()
        await appeared(pg, "[role=menu]")
        header_menus[label] = await pg.locator("[role=menuitem] > span.truncate").all_text_contents()
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=menu]", gone=True)
        escaped[label] = await pg.evaluate("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName")
    ok("D80 the title and ⋯ menus both list New Session Here first and Close Session last, focus returns to the original button after Esc",
       escaped == {"会话菜单": "会话菜单", "更多": "更多"} and
       all(items == ["在此处新建会话", "重命名", "复制会话 id", "关闭会话"] for items in header_menus.values()),
       (escaped, header_menus))

    # Several points of the desktop new session page (components §11, settled by the demo 2026-12-11) are checked in the next four. Menu fade-out: read from the layers that aren't collapsing
    ns_menus = """[...document.querySelectorAll('[role=menu]:not([data-ending-style])')].map((m) => [...m.querySelectorAll('[role^=menuitem]')].map((x) => ({
      text: [...x.querySelectorAll('span.truncate, span.min-w-0')].map((s) => s.firstChild?.nodeType === 3 ? s.textContent : '').find(Boolean) ?? x.textContent.trim(),
      checked: !!x.querySelector('.lucide-check'), off: x.hasAttribute('data-disabled'), sub: !!x.querySelector('.lucide-chevron-right'),
      dot: x.querySelector('.dot')?.dataset.attention ?? x.querySelector('.dot')?.dataset.result ?? null,
      end: x.querySelector('span[title]')?.title ?? null })))"""
    ns_row = "[...document.querySelectorAll('main [data-target-row] button')].map((b) => b.textContent.trim())"
    ns_focus = "(() => { const a = document.activeElement; return a?.getAttribute('aria-label') ?? a?.tagName; })()"

    # D76 “Project ⌄” has two levels: lists this device's projects (the current one checked, git projects ending in ›), last “Import Project…” (the string is still Chinese here); hovering a git project opens the second level beside it: the main checkout writes branch main,
    # a worktree writes its name, the row end writes the branch, one with a running session gets a dot by its name, last “New Worktree…” (Chinese here); the keyboard → opens the second level, Esc folds it back, another Esc closes all and focus stays on that button;
    # → ↓ Return picks a worktree: the target row reads “harbor · fix/retry-backoff”, menus all close, the cursor returns to the prompt; clicking the project row itself is the main checkout, likewise back to the prompt.
    # “Device ⌄” lists this domain's devices, an online name followed by a green dot, an offline device (conn=machine) a hollow dot, greyed and not selectable
    await fresh()
    await pg.evaluate(f"{st}.newSession({{ kind: 'project', machine: 'mini', repo: 'harbor' }})")
    await settled(pg)
    first = second = keyed = clicked = escaped = devices = None
    walked = None
    try:
        await pg.locator('main [aria-label="项目"]').click()
        await appeared(pg, "[role=menu]")
        first = await pg.evaluate(ns_menus)
        await pg.get_by_role("menuitem", name="harbor", exact=True).hover()
        await appeared(pg, "[role=menuitem]:has-text('新 worktree')")
        second = await pg.evaluate(ns_menus)
        await pg.keyboard.press("Escape")
        await still(pg)
        escaped = [len(await pg.evaluate(ns_menus))]
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=menu]", gone=True)
        escaped.append(await pg.evaluate(ns_focus))
        await pg.keyboard.press("Enter")
        await appeared(pg, "[role=menu]")
        await pg.keyboard.press("ArrowRight")
        await appeared(pg, "[role=menuitem]:has-text('新 worktree')")
        await pg.keyboard.press("ArrowDown")
        await pg.keyboard.press("Enter")
        await appeared(pg, "[role=menu]", gone=True)
        keyed = (await pg.evaluate(ns_row), await pg.evaluate(ns_focus))
        await pg.locator('main [aria-label="项目"]').click()
        await appeared(pg, "[role=menu]")
        await pg.get_by_role("menuitem", name="harbor", exact=True).click()
        await appeared(pg, "[role=menu]", gone=True)
        clicked = (await pg.evaluate(ns_row), await pg.evaluate(ns_focus))
        await fresh("conn=machine")
        await pg.evaluate(f"{st}.newSession({{ kind: 'session', id: 's01' }})")
        await settled(pg)
        await pg.locator('main [aria-label="设备"]').click()
        await appeared(pg, "[role=menu]")
        devices = await pg.evaluate(ns_menus)
        await pg.keyboard.press("Escape")
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    ok(
        "D76 “Project ⌄” has two levels: harbor checked with ›, last “Import Project…” (Chinese string); hovering harbor opens beside it main (checked), fix-retry-backoff and other worktrees (branch at the row end, a dot on the running one), “New Worktree…” (Chinese string);"
        "Esc folds the second level first, another Esc closes all and focus stays on “Project”; → ↓ Return picks a worktree yielding “harbor · fix/retry-backoff”, menus all close, the cursor back at the prompt; clicking harbor itself is the main checkout;"
        "the device menu shows a green dot online, a hollow greyed one offline",
        walked is None
        and [x["text"] for x in first[0]] == ["harbor", "导入项目…"] and first[0][0]["checked"] and first[0][0]["sub"] and not first[0][1]["sub"]
        and len(second) == 2 and second[1][0]["text"] == "main" and second[1][0]["checked"] and second[1][-1]["text"] == "新 worktree…"
        and any(x["text"] == "fix-retry-backoff" and x["end"] == "fix/retry-backoff" for x in second[1])
        and any(x["dot"] == "working" for x in second[1]) and all(x["dot"] in (None, "working") for x in second[1])
        and escaped == [1, "项目"]
        and keyed == (["Mac mini", "harbor · fix/retry-backoff"], "提示词")
        and clicked == (["Mac mini", "harbor"], "提示词")
        and [(x["text"], x["dot"], x["off"]) for x in devices[0]] == [("Mac mini", "offline", True), ("MacBook Pro", "ok", False)],
        walked or (first, second, escaped, keyed, clicked, devices),
    )

    # D77 “New Worktree…” (components §11): a small dialog in the middle of the window, “New Worktree” top left, “New branch / Existing branch” top right; name and new branch name are the same random name,
    # the name fully selected and ready to type over, “Based on” is main, the actual folder written below; typing fix-login changes the branch and folder with it, once the branch is edited by hand they stop following; a taken name gets a red box and “Done” can't be clicked;
    # checking out an existing branch greys out branches checked out elsewhere and writes “In xx”; Esc closes it and the target stays; typing “fix-login ” (surrounding whitespace ignored) and Return = Done: the target row reads “harbor · New worktree fix-login”, the middle sentence writes fix-login,
    # the cursor back at the prompt, nothing created yet; sending makes exactly 1 create with new_worktree, and the fix-login branch appears in the tree
    fields = """(() => { const d = document.querySelector('[role=dialog]'); if (!d) return null; const f = d.querySelectorAll('input');
      return { title: d.querySelector('h2')?.textContent, mode: d.querySelector('[role=radio][aria-checked=true]')?.textContent,
               fields: [...f].map((i) => [i.getAttribute('aria-label'), i.value, i.getAttribute('aria-invalid') === 'true']),
               path: d.querySelector('[data-worktree-path]')?.textContent, done: [...d.querySelectorAll('button')].find((b) => b.textContent === '完成')?.disabled,
               selected: document.activeElement === f[0] && f[0].selectionStart === 0 && f[0].selectionEnd === f[0].value.length };
    })()"""

    async def open_worktree():
        await pg.locator('main [aria-label="项目"]').click()
        await appeared(pg, "[role=menu]")
        await pg.get_by_role("menuitem", name="harbor", exact=True).hover()
        await appeared(pg, "[role=menuitem]:has-text('新 worktree')")
        await pg.get_by_role("menuitem", name="新 worktree…").click()
        await appeared(pg, "[role=dialog] input")

    await fresh()
    await pg.evaluate(f"{st}.newSession({{ kind: 'project', machine: 'mini', repo: 'harbor' }})")
    await settled(pg)
    opened = typed = hand = taken = busy = cancelled = done = created = None
    walked = None
    try:
        await open_worktree()
        opened = await pg.evaluate(fields)
        await pg.keyboard.type("fix-login")
        typed = await pg.evaluate(fields)
        await pg.get_by_role("textbox", name="新分支名").fill("feat/login")
        await pg.get_by_role("textbox", name="名字").fill("fix-login-2")
        hand = await pg.evaluate(fields)
        await pg.get_by_role("textbox", name="名字").fill("fix-retry-backoff")
        taken = await pg.evaluate(fields)
        await pg.get_by_role("radio", name="检出已有分支").click()
        await pg.get_by_role("button", name="分支", exact=True).click()
        await appeared(pg, "[role=menu]")
        busy = [(x["text"], x["off"]) for x in (await pg.evaluate(ns_menus))[0]]
        busy_said = await pg.locator("[role=menu] [role=menuitem]", has_text="feat/export-csv").inner_text()
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=menu]", gone=True)
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=dialog]", gone=True)
        cancelled = (await pg.evaluate(ns_row), await pg.evaluate(ns_focus))
        await open_worktree()
        await pg.keyboard.type("fix-login ")
        await pg.keyboard.press("Enter")
        await appeared(pg, "[role=dialog]", gone=True)
        done = (await pg.evaluate(ns_row), await pg.evaluate("document.querySelector('main [data-hero] p')?.textContent"), await pg.evaluate(ns_focus), len(await log("create")))
        await pg.keyboard.type("修登录")
        await pg.keyboard.press("Enter")
        await settled(pg)
        created = (await log("create"), await pg.locator("[data-row-key='b:mini/harbor/fix-login']").count() == 1)
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    name = opened and opened["fields"][0][1]
    ok(
        "D77 the New Worktree dialog: “New Worktree” and “New branch”, name and new branch name the same random name, the name fully selected, based on main, folder ~/.cove/worktrees/harbor/name;"
        "typing fix-login changes the branch and folder with it, after editing the branch by hand they stop following; a taken name gets a red box and “Done” can't be clicked; while checking out, one checked out elsewhere is greyed and writes “In xx”; Esc closes it and the target stays;"
        "typing “fix-login ” and Return (whitespace ignored): “harbor · New worktree fix-login”, fix-login in the middle sentence, the cursor back at the prompt, nothing created yet; sending makes 1 create with new_worktree and the tree has fix-login",
        walked is None
        and opened == {"title": "新 worktree", "mode": "新建分支", "fields": [["名字", name, False], ["新分支名", name, False]],
                       "path": f"~/.cove/worktrees/harbor/{name}", "done": False, "selected": True}
        and bool(re.fullmatch(r"[a-z]+-[a-z]+", name or ""))
        and typed["fields"] == [["名字", "fix-login", False], ["新分支名", "fix-login", False]] and typed["path"] == "~/.cove/worktrees/harbor/fix-login"
        and hand["fields"] == [["名字", "fix-login-2", False], ["新分支名", "feat/login", False]]
        and taken["fields"][0] == ["名字", "fix-retry-backoff", True] and taken["done"] is True
        and ("feat/export-csv", True) in busy and ("release/2.4", False) in busy and "在 feat-export-csv 里" in busy_said
        and cancelled == (["Mac mini", "harbor"], "提示词")
        and done == (["Mac mini", "harbor · 新 worktree fix-login"], "我们应该在 fix-login 中做些什么？", "提示词", 0)
        and len(created[0]) == 1 and created[0][0]["branch"] == "mini/harbor/fix-login"
        and created[0][0]["new_worktree"] == {"name": "fix-login", "mode": "new", "branch": "fix-login", "base": "main"} and created[1],
        walked or (opened, typed, hand, taken, busy, cancelled, done, created),
    )

    # D78 switching devices, an offline device and one that can't start (components §11): coming in from s07's “New Session Here” gives MacBook Pro · lantern · feat/plugin-api and Codex;
    # having changed the model and typed text, switching to Mac mini gives that device's first project's main checkout (harbor), the first installed agent (Claude Code) and the menu's first item (Opus 5.5 high), text still there, cursor at the prompt;
    # an offline device (conn=machine) doesn't switch: the composer folds into a one-row narrow strip “Mac mini is offline. Reconnecting” with a small spinner, no retry, the ＋ and the pill gone, the project button not clickable,
    # devices still selectable, switching to MacBook Pro allows typing; the hub unreachable writes “Can't reach the hub. You can send once it's back.” with “Retry” and no spinner;
    # with no project on the device the project button writes “Folder” and one sentence below the box “No projects on MacBook Pro yet”; when the last-used agent isn't installed there, one sentence below the box “Antigravity is not installed on build-01”, the mark unchanged
    composer = """(() => { const box = document.querySelector('main textarea'), block = box?.closest('.composer-block'), strip = block?.querySelector('[data-strip]');
      const pill = (l) => document.querySelector(`main [aria-label="${l}"]`)?.textContent.trim() ?? null;
      return box && { disabled: box.disabled, said: box.disabled ? box.placeholder : null, value: box.value, spin: !!block.querySelector('.spin'),
               retry: [...block.querySelectorAll('button')].some((b) => b.textContent.trim() === '重试'), buttons: block.querySelectorAll('button').length,
               folded: !!strip && block.getBoundingClientRect().height - strip.getBoundingClientRect().height < 2,
               project: document.querySelector('main [aria-label="项目"]')?.disabled ?? null, agent: pill('agent'), model: pill('模型'),
               reason: document.querySelector('main [data-reason-line]')?.textContent ?? null };
    })()"""

    async def device(name):
        await pg.locator('main [aria-label="设备"]').click()
        await appeared(pg, "[role=menu]")
        await pg.get_by_role("menuitem", name=name).click()
        await appeared(pg, "[role=menu]", gone=True)

    switched = offline = back = hub = empty = agy = None
    walked = None
    try:
        await fresh()
        await pg.evaluate(f"{st}.newSession({{ kind: 'session', id: 's07' }})")
        await settled(pg)
        switched = [await pg.evaluate(ns_row), await pg.evaluate(composer)]
        await pg.locator('main [aria-label="模型"]').click()
        await pg.get_by_role("menuitem", name="GPT-6.2 Sol mini", exact=True).click()
        await pg.get_by_role("menuitem", name="high", exact=True).click()
        await appeared(pg, "[role=menu]", gone=True)
        await pg.get_by_role("textbox", name="提示词").fill("先别推")
        await device("Mac mini")
        switched += [await pg.evaluate(ns_row), await pg.evaluate(composer), await pg.evaluate(ns_focus)]
        await fresh("conn=machine")
        await pg.evaluate(f"{st}.newSession({{ kind: 'session', id: 's01' }})")
        await appeared(pg, "main .spin")
        offline = [await pg.evaluate(ns_row), await pg.evaluate(composer), await pg.locator('main [aria-label="设备"]').is_enabled()]
        await device("MacBook Pro")
        back = [await pg.evaluate(ns_row), await pg.evaluate(composer), await pg.evaluate(ns_focus)]
        await fresh("conn=hub")
        await pg.evaluate(f"{st}.newSession(null)")
        await appeared(pg, "main textarea:disabled")
        hub = await pg.evaluate(composer)
        await fresh("data=empty")
        await pg.evaluate(f"{st}.newSession(null)")
        await settled(pg)
        await device("MacBook Pro")
        empty = [await pg.evaluate(ns_row), await pg.evaluate(composer)]
        await fresh()
        await pg.evaluate(f"{st}.setDomain('lab')")
        await settled(pg)
        await pg.evaluate(f"{st}.newSession(null)")
        await settled(pg)
        await pg.locator('main [aria-label="agent"]').click()
        await pg.get_by_role("menuitem", name="Antigravity").click()
        await appeared(pg, "[role=menu]", gone=True)
        await pg.get_by_role("textbox", name="提示词").fill("跑一遍")
        await pg.keyboard.press("Enter")
        await settled(pg)
        await pg.evaluate(f"{st}.newSession({{ kind: 'project', machine: 'build-01', repo: 'fieldnotes' }})")
        await settled(pg)
        agy = [await pg.evaluate(ns_row), await pg.evaluate(composer)]
        await pg.locator('main [aria-label="agent"]').click()
        await appeared(pg, "[role=menu]")
        agy.append([(x["text"], x["off"]) for x in (await pg.evaluate(ns_menus))[0]])
        await pg.keyboard.press("Escape")
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    ok(
        "D78 coming in from s07 gives MacBook Pro · lantern · feat/plugin-api and Codex; after changing the model and typing, switching to Mac mini gives harbor, Claude Code and Opus 5.5 high, the text still there and the cursor at the prompt;"
        "Mac mini offline doesn't switch: a one-row strip “Mac mini is offline. Reconnecting” with a spinner, no retry, ＋ or pill, the project not clickable, devices still selectable, switching to MacBook Pro allows typing;"
        "the hub unreachable sentence carries “Retry” and no spinner; with no project it writes “Folder” and “No projects on MacBook Pro yet”; last used Antigravity and build-01 lacks it: “Antigravity is not installed on build-01”, the mark unchanged, the menu listing only Claude Code, Codex and Terminal",
        walked is None
        and switched[0] == ["MacBook Pro", "lantern · feat/plugin-api"] and switched[1]["agent"] == "Codex" and switched[1]["model"] == "GPT-6.2 Sol medium"
        and switched[2] == ["Mac mini", "harbor"] and switched[3]["agent"] == "Claude Code" and switched[3]["model"] == "Opus 5.5 high"
        and switched[3]["value"] == "先别推" and switched[4] == "提示词"
        and offline[0] == ["Mac mini", "harbor · fix/retry-backoff"] and offline[2]
        and {k: offline[1][k] for k in ("disabled", "said", "spin", "retry", "buttons", "folded", "project", "agent", "reason")}
        == {"disabled": True, "said": "Mac mini 离线，正在重连", "spin": True, "retry": False, "buttons": 0, "folded": True, "project": True, "agent": None, "reason": None}
        and back[0] == ["MacBook Pro", "lantern"] and not back[1]["disabled"] and back[1]["project"] is False and back[2] == "提示词"
        and hub["said"] == "无法连接中枢，恢复连接后可发送" and hub["retry"] and not hub["spin"] and hub["folded"]
        and empty[0] == ["MacBook Pro", "目录"] and empty[1]["reason"] == "MacBook Pro 上还没有项目"
        and agy[0] == ["build-01", "fieldnotes"] and agy[1]["agent"] == "Antigravity" and agy[1]["reason"] == "build-01 上没有安装 Antigravity"
        and agy[2] == [("Claude Code", False), ("Codex", False), ("终端", False)],
        walked or (switched, offline, back, hub, empty, agy),
    )

    # D79 reaching a new session from the sidebar and the session menu (components §1, §11): hovering a project row or branch row, the row end swaps to “…” and “New Session” (the project row's device label gives way);
    # “…” pops the same menu as right-click; the branch row's “New Session” enters that branch, the project row the main checkout, the cursor at the prompt, nothing else popping up; an offline device's project row has only “…”,
    # and right-click has no “New Session” either (branch rows have no menu); a session row's right-click first item is “New Session Here”, entering that session's worktree and agent
    actions = "[...document.querySelectorAll('[data-row-actions]')].filter((x) => x.offsetParent).map((x) => [x.closest('[data-row-key]').dataset.rowKey, [...x.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))])"
    tag = "(() => { const t = document.querySelector(\"[data-row-key='g:mbp/harbor'] .bg-fill\"); return t ? getComputedStyle(t).display : null; })()"
    hovered = via_more = via_right = branch_new = group_new = offline_menus = here = None
    walked = None
    try:
        await fresh("conn=machine")
        hovered = {}
        for key in ("g:mbp/harbor", "b:mbp/lantern/feat/plugin-api", "s:s07", "g:mini/harbor", "b:mini/harbor/main", "b:mini/harbor/feat/export-csv"):
            await pg.locator(f"[data-row-key='{key}']").hover()
            await settled(pg)
            hovered[key] = await pg.evaluate(actions)
            if key == "g:mbp/harbor":
                hovered["tag"] = await pg.evaluate(tag)
        row = pg.locator("[data-row-key='b:mbp/lantern/feat/plugin-api']")
        await row.click(button="right")
        await appeared(pg, "[role=menu]")
        via_right = await pg.evaluate(ns_menus)
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=menu]", gone=True)
        await row.hover()
        await row.get_by_role("button", name="更多").click()
        await appeared(pg, "[role=menu]")
        via_more = await pg.evaluate(ns_menus)
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=menu]", gone=True)
        await row.hover()
        await row.get_by_role("button", name="新会话").click()
        await settled(pg)
        branch_new = (await pg.evaluate(ns_row), await pg.evaluate(ns_focus), (await log("new"))[-1], await pg.locator("[role=menu], [role=dialog]").count())
        group = pg.locator("[data-row-key='g:mbp/harbor']")
        await group.hover()
        await group.get_by_role("button", name="新会话").click()
        await settled(pg)
        group_new = (await pg.evaluate(ns_row), await pg.evaluate(ns_focus))
        offline_menus = {}
        for key in ("g:mini/harbor", "b:mini/harbor/main", "b:mini/harbor/feat/export-csv"):
            await pg.locator(f"[data-row-key='{key}']").click(button="right")
            await settled(pg)
            offline_menus[key] = [(x["text"], x["off"]) for m in await pg.evaluate(ns_menus) for x in m]
            await pg.keyboard.press("Escape")
            await appeared(pg, "[role=menu]", gone=True)
        await pg.locator("[data-row-key='s:s07']").click(button="right")
        await appeared(pg, "[role=menu]")
        listed = [x["text"] for x in (await pg.evaluate(ns_menus))[0]]
        await pg.get_by_role("menuitem", name="在此处新建会话").click()
        await settled(pg)
        here = (listed, await pg.evaluate(ns_row), await pg.evaluate("document.querySelector('main [aria-label=\"agent\"]')?.textContent.trim()"), await pg.evaluate(ns_focus))
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    both = ["更多", "新会话"]
    ok(
        "D79 sidebar: hovering MacBook Pro's project row and branch row shows “…” and “New Session” (the device label gives way), an offline project shows only “…”, branches have no actions; “…” and right-click give the same menu;"
        "the branch row's “New Session” enters lantern · feat/plugin-api, the project row enters harbor, the cursor at the prompt and nothing popping up; offline offers no new session and greys Remove; a session row on hover has only “…”, and the menu's first item “New Session Here” enters s07's worktree and Codex",
        walked is None
        and hovered["g:mbp/harbor"] == [["g:mbp/harbor", both]] and hovered["tag"] == "none"
        and hovered["b:mbp/lantern/feat/plugin-api"] == [["b:mbp/lantern/feat/plugin-api", both]]
        and hovered["s:s07"] == [["s:s07", ["更多"]]]
        and hovered["g:mini/harbor"] == [["g:mini/harbor", ["更多"]]] and hovered["b:mini/harbor/main"] == []
        and hovered["b:mini/harbor/feat/export-csv"] == []
        and via_more == via_right and [x["text"] for x in via_right[0]][0] == "新会话"
        and branch_new[:2] == (["MacBook Pro", "lantern · feat/plugin-api"], "提示词") and branch_new[2].get("branch") == "mbp/lantern/feat/plugin-api" and branch_new[3] == 0
        and group_new == (["MacBook Pro", "harbor"], "提示词")
        and offline_menus == {"g:mini/harbor": [("移除项目", True)], "b:mini/harbor/main": [], "b:mini/harbor/feat/export-csv": []}
        and here == (["在此处新建会话", "在终端面打开", "重命名", "复制会话 id", "关闭会话"], ["MacBook Pro", "lantern · feat/plugin-api"], "Codex", "提示词"),
        walked or (hovered, via_right, via_more, branch_new, group_new, offline_menus, here),
    )

    # D82 the composer's bottom row wraps at narrow widths (components §7 “In a narrow window or with large text the right group wraps as a whole”): at 400 wide the new session page doesn't fit, agent, model and send move as a whole to the next line,
    # still right-aligned, the whole send button inside the box; session s01's composer (model, send) likewise; at 1280 wide they stay on one line
    composer_row = """(() => { const send = document.querySelector('main [aria-label="发送"]'), group = send.parentElement, row = group.closest('div');
      const s = send.getBoundingClientRect(), g = group.getBoundingClientRect(), r = row.getBoundingClientRect(), first = row.firstElementChild.getBoundingClientRect();
      const mid = (b) => b.top + b.height / 2, pad = parseFloat(getComputedStyle(row).paddingRight);
      return { inside: s.left >= r.left && s.right <= r.right, together: [...group.children].every((k) => Math.abs(mid(k.getBoundingClientRect()) - mid(s)) < 0.5),
               right: Math.abs(r.right - pad - g.right) < 0.5, wrapped: s.top >= first.bottom - 0.5 }; })()"""
    rows = {}
    for width in (1280, 400):
        for page in ("newSession(null)", "openSession('s01')"):
            wp = await open_desktop(browser, base, "", width=width)
            await wp.evaluate(f"{st}.{page}")
            await settled(wp)
            rows[(page, width)] = await wp.evaluate(composer_row)
            await wp.close()
    one = {"inside": True, "together": True, "right": True, "wrapped": False}
    two = {**one, "wrapped": True}
    ok(
        "D82 the composer's bottom row wraps at narrow widths: at 400 wide the new session page's agent, model and send move as a whole to the next line, still right-aligned, send inside the box, session s01's model and send likewise; at 1280 wide one line",
        rows == {(p, w): (one if w == 1280 else two) for p in ("newSession(null)", "openSession('s01')") for w in (1280, 400)},
        rows,
    )

    # D13 list rows for an offline device: a running session no longer shows as running (faded logo, hollow dot at the row end, title dropped to text2 once
    # another session is open), the screen reader reads “Device offline”; an unreachable hub reads “State unknown”; its collapsed branch ends in the same ring
    row = (
        "(key) => { const r = document.querySelector(`#session-tree [data-row-key=\"${key}\"]`); const m = r?.querySelector('.mark');"
        " return r && { label: r.getAttribute('aria-label'), attention: r.dataset.attention, quiet: m?.dataset.quiet !== undefined,"
        " dot: r.querySelector('.dot')?.dataset.attention ?? null, onMark: !!m?.querySelector('.dot'), dim: !!r.querySelector('.text-text2') }; }"
    )
    seen = {}
    for conn in ("machine", "hub"):
        await fresh(f"conn={conn}")
        await pg.evaluate(f"{st}.openSession('s03')")
        await settled(pg)
        await pg.evaluate(f"{st}.openSession('s01')")
        await settled(pg)
        seen[conn] = await pg.evaluate(row, "s:s03")
        await pg.evaluate(f"{st}.setExpanded('mini/harbor/main', false)")
        await settled(pg)
        seen[conn]["branch"] = await pg.evaluate(
            "document.querySelector('#session-tree [data-row-key=\"b:mini/harbor/main\"] .dot')?.dataset.attention ?? null"
        )
    off, hub = seen["machine"], seen["hub"]
    ok(
        "D13 list rows for an offline device: a running session isn't shown as running (faded logo, hollow dot at the row end, title text2), reads “…, Device offline”; an unreachable hub reads “State unknown”; the collapsed branch ends in the same ring",
        off is not None
        and (off["attention"], off["quiet"], off["dot"], off["onMark"], off["dim"]) == ("idle", True, "offline", False, True)
        and off["label"].endswith("，设备离线")
        and off["branch"] == "offline"
        and hub is not None
        and hub["dot"] == "offline"
        and hub["branch"] == "offline"
        and hub["label"].endswith("，状态未知"),
        seen,
    )

    # D14 /goal is the agent's own command: leaves one row, sets the goal, the session doesn't start a new turn
    await fresh()
    await pg.evaluate(f"{st}.openSession('s06')")
    await settled(pg)
    await pg.fill("main textarea", "/goal 每条说明都是一句话")
    await pg.keyboard.press("Enter")
    await settled(pg)
    phase = await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's06').phase")
    body = await pg.inner_text("main")
    ok("D14 /goal sets the goal without starting a new turn", phase == "stopped" and "每条说明都是一句话" in body, (phase,))

    # D15 done-unseen: the green dot at the row end disappears once seen, and doesn't come back after switching away
    await fresh()
    dot = "document.querySelector('#session-tree [data-row-key=\"s:s04\"] .dot')?.dataset.attention ?? null"
    before = await pg.evaluate(dot)
    on_mark = await pg.evaluate("!!document.querySelector('#session-tree .mark .dot')")
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    ok(
        "D15 done-unseen: the green dot sits at the row end, never on the mark, and disappears once seen",
        before == "done" and not on_mark and await pg.evaluate(dot) is None,
        (before, on_mark, await pg.evaluate(dot)),
    )

    # D16 keyboard: ↑↓ move the cursor, Return opens, ← returns to the branch and collapses it, → expands
    await fresh()
    selected = "document.querySelector('#session-tree [data-cursor]')?.dataset.rowKey ?? null"
    await pg.focus("#session-tree")
    await pg.keyboard.press("Home")
    first = await pg.evaluate(selected)
    await pg.keyboard.press("ArrowDown")
    second = await pg.evaluate(selected)
    await pg.keyboard.press("ArrowUp")
    back_up = await pg.evaluate(selected)
    for _ in range(20):
        if (await pg.evaluate(selected) or "").startswith("s:"):
            break
        await pg.keyboard.press("ArrowDown")
    session_key = await pg.evaluate(selected)
    await pg.keyboard.press("Enter")
    opened = await pg.evaluate(f"{st}.detail.id ?? null")
    await pg.focus("#session-tree")
    await pg.keyboard.press("ArrowLeft")
    branch_key = await pg.evaluate(selected)
    expanded = f"document.querySelector('#session-tree [data-row-key=\"' + {branch_key!r} + '\"]')?.getAttribute('aria-expanded')"
    await pg.keyboard.press("ArrowLeft")
    collapsed = await pg.evaluate(expanded)
    await pg.keyboard.press("ArrowRight")
    reopened = await pg.evaluate(expanded)
    ok(
        "D16 keyboard: ↑↓ move, Return opens, ← returns to the branch and collapses, → expands",
        first and second and first != second and back_up == first and opened == session_key[2:] and (branch_key or "").startswith("b:") and collapsed == "false" and reopened == "true",
        (first, second, back_up, session_key, opened, branch_key, collapsed, reopened),
    )

    # D17 search: the search icon in the sidebar's top row expands the search field; searching by title, repository, branch, device name keeps the tree shape, all expanded; no hits writes one line
    await fresh()
    search_check = "D17 search: the field is normally folded, expanding only on clicking the sidebar's top search icon, the cursor inside; results keep the tree shape, all expanded, searching by device name works too, no hits writes “No results for “zzzz””"
    nav = pg.get_by_role("navigation", name="会话")
    search = pg.locator("#search-input")
    tree = pg.locator("#session-tree")
    branches = tree.locator('[data-row-key^="b:"]')
    try:
        await expect_ui(search).to_have_count(0)
        await nav.get_by_role("button", name="搜索").click()
        await expect_ui(search).to_be_focused()
        await search.fill("csv")
        await expect_ui(tree.get_by_text("导出 CSV 的分页", exact=True)).to_be_visible()
        await expect_ui(branches.first).to_have_attribute("aria-expanded", "true")
        await expect_ui(tree.locator('[data-row-key^="b:"]:not([aria-expanded="true"])')).to_have_count(0)
        await search.fill("mini")
        # This Mac mini session is not a CSV hit so it cannot pass on the previous result.
        await expect_ui(tree.get_by_text("重试退避加上抖动", exact=True)).to_be_visible()
        await search.fill("zzzz")
        await expect_ui(nav.get_by_text("没有「zzzz」", exact=False)).to_be_visible()
    except AssertionError as err:
        ok(search_check, False, err)
    else:
        ok(search_check, True)

    # D18 light/dark switching: the whole page follows
    await fresh()
    bg = "getComputedStyle(document.body).backgroundColor"
    dark = (await pg.evaluate("document.documentElement.dataset.theme"), await pg.evaluate(bg))
    await pg.evaluate(f"{st}.setTheme('light')")
    await settled(pg)
    light = (await pg.evaluate("document.documentElement.dataset.theme"), await pg.evaluate(bg))
    ok("D18 light/dark switching", dark[0] == "dark" and light[0] == "light" and dark[1] != light[1], (dark, light))

    # D19 the box on the terminal surface: the frame and the row inside it are the same width
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04', 'terminal')")
    # An empty grid already has stable text (the cursor space). The last line of s04 follows the box.
    widths = []
    if await appeared(pg, '.xterm-rows > div:has-text("? for shortcuts")', timeout=30000):
        await written(pg, ".xterm-rows")
        widths = await pg.evaluate(
            "[...document.querySelectorAll('.xterm-rows > div')].filter(r => /^[╭│╰]/.test(r.textContent)).map(r => Math.round([...r.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0)))"
        )
    ok("D19 the terminal box aligns: the top and bottom frame lines and the middle row are the same width", len(widths) == 3 and max(widths) - min(widths) <= 2, {"widths": widths})

    # D54 conversation ↔ terminal (flows §5): the terminal opens only once, staying underneath when back in the conversation (the same xterm, selection kept); ⌥⌘1 inside the terminal belongs to the app, and switching back puts focus in the terminal
    face = ".terminal-face"
    term_state = f"""(() => {{
      const x = document.querySelector('{face} .xterm');
      return {{ faces: document.querySelectorAll('{face}').length, kept: x?.dataset.kept ?? null, selected: document.querySelectorAll('{face} .xterm-selection > div').length,
        focus: !!document.activeElement?.closest('{face} .xterm'), shown: x ? getComputedStyle(x).visibility : null, face: {st}.detail.face }};
    }})()"""
    await pg.evaluate(f"document.querySelector('{face} .xterm').dataset.kept = 'yes'")
    await pg.click(f"{face} .xterm-screen")
    await pg.keyboard.press("Meta+KeyA")
    await settled(pg)
    selected = await pg.evaluate(term_state)
    await pg.keyboard.press("Meta+Alt+Digit1")
    await settled(pg)
    in_chat = await pg.evaluate(term_state)
    chat_focus = await pg.evaluate("document.activeElement?.tagName")
    await pg.keyboard.press("Meta+Alt+Digit2")
    await settled(pg)
    back = await pg.evaluate(term_state)
    ok(
        "D54 conversation ↔ terminal: ⌘A selects all in the terminal, ⌥⌘1 inside the terminal switches to the conversation (the terminal hidden underneath, not closed), ⌥⌘2 switches back to the same terminal with the selection kept and focus in the terminal",
        selected["selected"] > 0 and selected["focus"]
        and in_chat["face"] == "chat" and in_chat["faces"] == 1 and in_chat["shown"] == "hidden" and chat_focus == "TEXTAREA"
        and back["face"] == "terminal" and back["faces"] == 1 and back["kept"] == "yes" and back["selected"] > 0 and back["focus"] and back["shown"] == "visible",
        (selected, in_chat, chat_focus, back),
    )

    # D55 ⌘F in the terminal finds text in the terminal without opening the sidebar search; text turns red when not found; esc folds it and returns focus to the terminal
    word = await pg.evaluate(f"document.querySelector('{face} .xterm-rows').textContent.match(/[A-Za-z]{{3,}}/)[0]")
    await pg.keyboard.press("Meta+KeyF")
    up = await appeared(pg, f"{face} input[aria-label='在终端中查找']")
    find = pg.get_by_role("textbox", name="在终端中查找")
    opened = (await find.count(), await pg.evaluate("document.activeElement?.getAttribute('aria-label')"), await pg.locator("#search-input").count())
    hit = miss = closed = None
    if up:
        await find.fill(word)
        await settled(pg)
        hit = (await find.get_attribute("aria-invalid"), await pg.evaluate(f"document.querySelectorAll('{face} .xterm-selection > div').length"))
        await find.fill("zzzqqq")
        await settled(pg)
        miss = await find.get_attribute("aria-invalid")
        await pg.keyboard.press("Escape")
        await settled(pg)
        closed = (await find.count(), await pg.evaluate(f"!!document.activeElement?.closest('{face} .xterm')"), await pg.evaluate(f"{st}.detail.face"))
    ok(
        "D55 ⌘F in the terminal: the find field appears at the terminal's top right, focus inside it, the sidebar search doesn't open; a hit is selected, a miss sets aria-invalid; esc folds it, focus returns to the terminal, still on the terminal surface",
        up and opened == (1, "在终端中查找", 0) and hit[0] == "false" and hit[1] > 0 and miss == "true" and closed == (0, True, "terminal"),
        (word, opened, hit, miss, closed),
    )

    # D20 form card: fields drawn by type, out-of-range errors reported in place, missing required blocks submit; submitted once, hidden input masked, the card leaves and a receipt stays
    await fresh()
    await pg.evaluate(f"{st}.openSession('s15')")
    await settled(pg)
    card = pg.locator(".bottom-area .ask-card")
    submit = card.get_by_role("button", name="提交")
    kinds = (await card.get_by_role("radio").count(), await card.get_by_role("switch").count(), await card.locator("input[type=password]").count())
    blocked = await submit.is_disabled()
    await card.get_by_label("保留旧版本").fill("12")
    error = await card.inner_text()
    still_blocked = await submit.is_disabled()
    await card.get_by_label("保留旧版本").fill("5")
    await card.get_by_label("部署 token").fill("tok-123")
    ready = await submit.is_enabled()
    await submit.click()
    # The answered card fades and sinks away first (motion “Question card leaving after answering”).
    await still(pg)
    answers = await log("answer")
    conv = await pg.locator(".conversation-scroll").inner_text()
    values = answers[0].get("values", {}) if answers else {}
    ok(
        "D20 form card: choices, switches, hidden inputs; out of range writes “Between 1 and 10” and submit is blocked, empty required blocks submit",
        kinds == (2, 1, 1) and blocked and "在 1 到 10 之间" in error and still_blocked and ready,
        (kinds, blocked, still_blocked, ready),
    )
    ok(
        "D20 form submits once: the number is a number, the token masked, the card leaves, leaving “Answered “Deploy preview environment””",
        len(answers) == 1 and answers[0]["choice"] == "accept" and values.get("keep") == 5 and values.get("token") == "••••" and await card.count() == 0 and "已填写「部署预览环境」" in conv,
        answers,
    )

    # D21 a queued message: while running and the agent can be steered, “Steer Now” appears, pressing it sends one steer, that row goes away and the words enter the conversation
    await fresh()
    await pg.evaluate(f"{st}.openSession('s08')")
    await pg.locator(".bottom-area textarea").fill("顺便看看横向滚动")
    await pg.locator(".bottom-area textarea").press("Enter")
    row = pg.locator(".bottom-area li", has_text="顺便看看横向滚动")
    shown = await row.get_by_role("button", name="现在插话").count()
    if shown:
        await row.get_by_role("button", name="现在插话").click()
    await settled(pg)
    steers = await log("steer")
    conv = await pg.locator(".conversation-scroll").inner_text()
    ok(
        "D21 “Steer Now”: sends one steer, the queued row goes away, the words enter the conversation, the session still running",
        shown == 1 and len(steers) == 1 and await pg.locator(".bottom-area li").count() == 0 and "顺便看看横向滚动" in conv and await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's08').phase") == "running",
        (shown, steers),
    )

    # D74 interrupt with ⌘. (flows key handling, §4): pressing inside the composer counts too, a running session sends one interrupt; pressing while interrupting or after it stops sends nothing
    await fresh("interrupt=hold")
    await pg.evaluate(f"{st}.openSession('s08')")
    await pg.locator(".bottom-area textarea").focus()
    await pg.keyboard.press("Meta+Period")
    await settled(pg)
    await pg.keyboard.press("Meta+Period")
    await settled(pg)
    await pg.evaluate("window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await settled(pg)
    await pg.keyboard.press("Meta+Period")
    await settled(pg)
    stops = await log("interrupt")
    phase = await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's08').phase")
    ok("D74 ⌘. interrupts the session on screen: sends one interrupt, and further presses while interrupting or after stopping send nothing", [x["session"] for x in stops] == ["s08"] and phase == "stopped", (stops, phase))

    # D91 interrupt wording (flows §4, events.md E5): clicking the square button first writes “Interrupting”, the button greys, further clicks send nothing; on interrupted it writes “This turn was interrupted”,
    # the session idle, the reply already written kept; on unknown it writes “Couldn't confirm the interrupt”; arriving after that turn already ended (E5 3) writes nothing;
    # two turns in one session each interrupted once leave their own “This turn was interrupted” at each turn's end, the second not swallowing the first
    async def d91_interrupt(sid):
        await pg.evaluate(f"{st}.openSession('{sid}')")
        await still(pg)
        stop = pg.locator(".bottom-area button[aria-label='中断']")
        await stop.click()
        await settled(pg)
        pressed = (await pg.locator("[data-working]").inner_text(), await stop.is_disabled())
        await stop.click(force=True)
        await settled(pg)
        return pressed

    async def d91_line():
        return await pg.evaluate("[...document.querySelectorAll('[data-stopped]')].map((e) => [e.dataset.stopped, e.textContent])")

    await fresh("interrupt=hold")
    d91 = [await d91_interrupt("s08")]
    await pg.evaluate("window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await settled(pg)
    d91 += [await d91_line(), await pg.evaluate(f"{st}.snap.sessions.find(s => s.id === 's08').phase"), "现在跑基准看" in await pg.locator("main").inner_text()]
    d91 += [await d91_interrupt("s03")]
    await pg.evaluate("window.coveDebug.settleInterrupt('s03', 'unknown')")
    await settled(pg)
    d91 += [await d91_line()]
    await fresh("interrupt=hold")
    await d91_interrupt("s08")
    await pg.evaluate("window.coveDebug.simulate('s08', 'stopped'); window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await settled(pg)
    d91 += [await d91_line(), [x["session"] for x in await log("interrupt")]]
    await fresh("interrupt=hold")
    await d91_interrupt("s08")
    await pg.evaluate("window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await settled(pg)
    box = pg.locator("main .bottom-area textarea")
    await box.fill("再跑一轮")
    await box.press("Enter")
    await settled(pg)
    await d91_interrupt("s08")
    await pg.evaluate("window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await settled(pg)
    d91 += [await d91_line(), [x["session"] for x in await log("interrupt")]]
    ok(
        "D91 interrupt first writes “Interrupting”, the button greys, further clicks send nothing; interrupted writes “This turn was interrupted”, the session idle, the half-written reply kept; unknown writes “Couldn't confirm the interrupt”; one whose turn already ended writes nothing;"
        "two turns each interrupted once leave one “This turn was interrupted” at each turn's end",
        d91[0][0].startswith("正在中断") and d91[0][1] and d91[1] == [["interrupted", "这一轮已中断"]] and d91[2] == "stopped" and d91[3]
        and d91[4][0].startswith("正在中断") and d91[5] == [["unconfirmed", "没能确认中断"]] and d91[6] == [] and d91[7] == ["s08"]
        and d91[8] == [["interrupted", "这一轮已中断"]] * 2 and d91[9] == ["s08", "s08"],
        d91,
    )

    # D92 the line operated by another session (components §6): at 400 wide the single column doesn't fit, so it wraps instead of truncating: “Auto-accept edits” and the time both stay, the icon on the first line
    await fresh("width=400")
    await pg.evaluate(f"{st}.openSession('s04')")
    await still(pg)
    d92 = await pg.evaluate(OP_LINE, "main [data-op]")
    ok(
        "D92 the “Operated by another session” line wraps at 400 wide without truncating: what it was changed to and the time are both visible, the icon on the first line",
        d92 and d92["text"].endswith("「自动允许编辑」 · 10:12") and d92["lines"] >= 2 and d92["clipped"] == [] and d92["iconOnFirst"],
        d92,
    )

    # D97 a task list item wraps as a whole sentence at narrow widths (components §6 reply body “Task lists”): at 400 wide s04's “listOrders 支持 after 游标和 limit”
    # fits on one line and stays one line, inline code isn't split letter by letter into columns; the box sits in the middle of the first line
    await fresh("width=400")
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    d97 = await pg.evaluate(
        "(() => { const li = [...document.querySelectorAll('main .task-list-item')].find((l) => l.textContent.includes('listOrders')); if (!li) return null;"
        " const lh = parseFloat(getComputedStyle(li).lineHeight), r = li.getBoundingClientRect(), box = li.querySelector('.md-task').getBoundingClientRect();"
        " return { lines: Math.round(r.height / lh), codes: [...li.querySelectorAll('code')].map((c) => c.getClientRects().length), centred: Math.abs(box.top + box.height / 2 - (r.top + lh / 2)) <= 1 }; })()"
    )
    ok(
        "D97 at 400 wide a task list item wraps as one sentence: “listOrders 支持 after 游标和 limit” stays on one line, inline code isn't split, the box sits in the middle of the first line",
        d97 == {"lines": 1, "codes": [1, 1, 1], "centred": True},
        d97,
    )

    # D93 sample mode's loading state (states §3, the dev panel's “Slow loading”, ?slow=1): with the hub slow, a session opened draws nothing for 300 ms,
    # then draws three static bars where the conversation goes (60%, 85%, 40%) with none of the conversation's text; the composer stays as usual
    await fresh("slow=1")
    await freeze_clock(pg)
    await pg.evaluate(f"{st}.openSession('s04')")
    await expect_ui(pg.locator("main [data-loading]")).to_be_attached()
    delay_load = json.loads((ROOT / "design/tokens/tokens.json").read_text())["delay"]["load"]
    await pg.clock.run_for(delay_load - 1)
    early = await pg.evaluate("document.querySelector('main [data-loading]')?.children.length ?? -1")
    await pg.clock.run_for(1)
    # React may commit after the timer fires. Keep the clock frozen at the deadline.
    await expect_ui(pg.locator("main [data-loading] > *")).to_have_count(3)
    d93 = await pg.evaluate(
        "(() => { const l = document.querySelector('main [data-loading]'); const cs = getComputedStyle(l); const inner = l.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);"
        " return { bars: [...l.children].map((x) => Math.round(x.getBoundingClientRect().width / inner * 100)),"
        " busy: l.getAttribute('aria-busy'), turns: document.querySelectorAll('main [data-turn]').length, box: !!document.querySelector('.bottom-area textarea') }; })()"
    )
    ok(
        "D93 sample mode “Slow loading”: nothing drawn for 300 ms, then three static bars (60%, 85%, 40%), none of the conversation's text, the composer still there",
        early == 0 and d93["bars"] == [60, 85, 40] and d93["busy"] == "true" and d93["turns"] == 0 and d93["box"],
        (early, d93),
    )

    # D94 domains with the wrong version (components §7, modules §5 “When a domain is unusable”): in the worst sample the sessions on the cloud (app update required) and the Raspberry Pi (hub update required) are listed as usual;
    # opening a session and the new session page, the bottom strip writes “Update the app to send” (no retry) and “You can send once the hub is updated” (with retry), never “offline”; on a NAS with no devices, the new session page writes “Can't reach the hub. You can send once it's back.” with retry
    d94 = {}
    walked = None
    try:
        for dom, sid, repo in (("cloud", "w904", "release-check"), ("pi", "w905", "home-sensors")):
            await fresh(f"data=worst&domain={dom}")
            await pg.locator(f"[data-row-key='b:w-{dom}/{repo}/main']").click(timeout=5000)
            listed = await pg.locator(f"[data-row-key='s:{sid}']").count()
            await pg.evaluate(f"{st}.openSession('{sid}')")
            await appeared(pg, "main textarea:disabled")
            session = await pg.evaluate(composer)
            await pg.evaluate(f"{st}.newSession(null)")
            await appeared(pg, "main [data-target-row]")
            d94[dom] = [listed, session, await pg.evaluate(composer), await pg.evaluate(ns_row)]
        await fresh("data=worst&domain=nas")
        await pg.evaluate(f"{st}.newSession(null)")
        await appeared(pg, "main textarea:disabled")
        d94["nas"] = await pg.evaluate(composer)
    except Exception as err:  # the session row or the strip never came: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    said = lambda c: {k: c[k] for k in ("disabled", "said", "retry", "spin", "folded")}  # noqa: E731
    ok(
        "D94 domains with the wrong version: cloud and Raspberry Pi sessions are listed as usual, the session and new session page strips write “Update the app to send” (no retry) and “You can send once the hub is updated” (with retry), device names written as usual; the new session page on a NAS with no devices writes “Can't reach the hub. You can send once it's back.”",
        walked is None
        and all(d94[d][0] == 1 for d in ("cloud", "pi"))
        and said(d94["cloud"][1]) == said(d94["cloud"][2]) == {"disabled": True, "said": "更新 App 后可发送", "retry": False, "spin": False, "folded": True}
        and said(d94["pi"][1]) == said(d94["pi"][2]) == {"disabled": True, "said": "中枢更新后可发送", "retry": True, "spin": False, "folded": True}
        and d94["cloud"][3][0] == "staging-runner" and d94["pi"][3][0] == "raspberrypi"
        and said(d94["nas"]) == {"disabled": True, "said": "无法连接中枢，恢复连接后可发送", "retry": True, "spin": False, "folded": True},
        walked or d94,
    )

    # D22 rewind: an agent that can undo files (Claude Code) has an “Undo file changes too” switch (on by default); the withdrawn sentence returns to the composer, selected
    await fresh()
    await pg.evaluate(f"{st}.openSession('s08')")
    await pg.evaluate("window.coveDebug.interrupt('s08'); window.coveDebug.settleInterrupt('s08', 'interrupted')")
    await pg.hover("[data-turn='0'] .rounded-bubble")
    await pg.get_by_role("button", name="回退到此处").first.click()
    toggle = pg.locator(".bottom-area").get_by_role("switch", name="同时撤销文件改动")
    on = await toggle.get_attribute("aria-checked")
    await toggle.click()
    await pg.locator(".bottom-area").get_by_role("button", name="回退", exact=True).click()
    await settled(pg)
    rewinds = await log("rewind")
    box = pg.locator(".bottom-area textarea")
    picked = await box.evaluate("b => [b.value, b.selectionStart, b.selectionEnd, document.activeElement === b]")
    ok(
        "D22 rewind: the switch is on by default, turning it off sends files=keep; the withdrawn sentence returns to the front of the composer, selected",
        on == "true" and [r.get("files") for r in rewinds] == ["keep"] and picked[0].startswith("先把量过的高度缓存起来") and picked[1] == 0 and picked[2] == len(picked[0]) and picked[3],
        (on, rewinds, picked),
    )

    # D23 an agent that can't undo files (Codex): no switch, the line says files are kept, files=keep logged
    await fresh()
    await pg.evaluate(f"{st}.openSession('s07')")
    await pg.hover("[data-turn='0'] .rounded-bubble")
    await pg.get_by_role("button", name="回退到此处").first.click()
    bar = await pg.locator(".bottom-area").inner_text()
    switches = await pg.locator(".bottom-area").get_by_role("switch").count()
    await pg.locator(".bottom-area").get_by_role("button", name="回退", exact=True).click()
    await settled(pg)
    ok("D23 Codex rewind: no switch, writes “Undo the turn after this; keep files”, files=keep logged", "保留文件" in bar and switches == 0 and [r.get("files") for r in await log("rewind")] == ["keep"], (bar, switches))

    # D24 “Archive” at the sidebar's bottom: the archive isn't in the list by default, pressing expands it and scrolls there, pressing again collapses
    await fresh()
    archive = pg.locator("nav").get_by_role("button", name="归档")
    rows0 = await pg.locator("#session-tree [data-row-key='archive']").count()
    await archive.click()
    await settled(pg)
    opened = (await archive.get_attribute("aria-expanded"), await pg.locator("#session-tree [data-row-key^='a:']").count())
    await archive.click()
    await settled(pg)
    ok(
        "D24 “Archive” at the bottom: folded by default with no archive rows in the list; pressing expands the archive, pressing again collapses",
        rows0 == 0 and opened[0] == "true" and opened[1] > 0 and await pg.locator("#session-tree [data-row-key^='a:']").count() == 0,
        (rows0, opened),
    )

    # D25 slash commands: the command name and its description are two columns that don't overlap
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator(".bottom-area textarea").fill("/")
    overlap = await pg.evaluate(
        "[...document.querySelectorAll('[role=listbox] [role=option]')].filter(o => o.children[0].getBoundingClientRect().right > o.children[1].getBoundingClientRect().left).length"
    )
    ok("D25 slash command names and descriptions don't overlap", overlap == 0 and await pg.locator("[role=listbox] [role=option]").count() >= 3, overlap)

    # D26 opening a session stays at the latest; when the bottom area grows it stays pinned to the bottom
    await fresh()
    await pg.set_viewport_size({"width": 1280, "height": 640})
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    gap = await pg.evaluate("(() => { const c = document.querySelector('.conversation-scroll'); return [c.scrollHeight - c.scrollTop - c.clientHeight, c.scrollHeight > c.clientHeight]; })()")
    await pg.locator(".bottom-area textarea").fill("一\n二\n三\n四\n五")
    await settled(pg)
    gap2 = await pg.evaluate("(() => { const c = document.querySelector('.conversation-scroll'); return c.scrollHeight - c.scrollTop - c.clientHeight; })()")
    ok("D26 opening a session stays at the latest, and still pinned to the bottom after the bottom area changes", gap[1] and gap[0] <= 2 and gap2 <= 2, (gap, gap2))
    await pg.set_viewport_size({"width": 1280, "height": 800})

    # D27 reading a plan at medium width: only the reader's own Back, with the same approval buttons below
    await fresh()
    await pg.set_viewport_size({"width": 900, "height": 800})
    await pg.evaluate(f"{st}.openSession('s07')")
    await pg.evaluate(f"{st}.openReader({{ kind: 'plan', id: 's07' }})")
    await settled(pg)
    backs = await pg.locator("main").get_by_role("button", name="返回").count()
    approve = await pg.locator("main").get_by_role("button", name="批准并自动改").count()
    ok("D27 reading a plan narrower than wide: only one Back at the top left, approval buttons at the bottom", backs == 1 and approve == 1, (backs, approve))
    await pg.set_viewport_size({"width": 1280, "height": 800})

    # D28 an edit's diff has line numbers: counted from the @@ header, deleted lines use the old numbers (the tool row expands in place, files.md §4)
    await fresh()
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    for fold in await pg.locator("main button[aria-expanded=false]:has-text('用时')").all():
        await fold.click()
    await open_groups(pg)
    await pg.locator("[data-step='s01/0/4']").click()
    await settled(pg)
    nums = await pg.evaluate("[...document.querySelector(\"[data-detail='s01/0/4'] .diff-scroll\").children].slice(0, 6).map(r => r.children[0].textContent)")
    ok("D28 an edit's diff has line numbers: counting from 8 after @@ -8 +8, deleted lines use the old numbers", nums[:4] == ["", "8", "9", "10"] and nums[4] == "11" and nums[5] == "12", nums)

    # D29 scheduled tasks: an empty name can't be saved; a mistyped time turns red and doesn't take effect; saving adds one row to the list; deleting pops a confirmation once (states §6) with focus on “Cancel”
    await fresh("module=tasks")
    # The list is the tasks sidebar now (feedback 6).
    listed = lambda: pg.get_by_role("navigation", name="定时任务").locator("li", has_text="每晚备份检查").count()  # noqa: E731
    await pg.get_by_role("button", name="新建定时任务").first.click()
    save = pg.get_by_role("button", name="保存")
    empty = await save.is_disabled()
    await pg.get_by_label("名称", exact=True).fill("每晚备份检查")
    await pg.get_by_label("时刻", exact=True).fill("25:00")
    sentence = pg.locator("main [aria-live=polite]", has_text="（").first
    bad = (await pg.get_by_label("时刻", exact=True).get_attribute("aria-invalid"), "09:00" in await sentence.inner_text())
    await pg.get_by_label("时刻", exact=True).fill("21:30")
    good = "21:30" in await sentence.inner_text()
    await pg.get_by_label("第一条消息", exact=True).fill("看一下昨晚的备份有没有成功")
    saved = False
    if await save.is_enabled():
        await save.click()
        await settled(pg)
        saved = await listed() == 1
    await pg.get_by_role("button", name="更多").click()
    await pg.get_by_role("menuitem", name="删除").click()
    confirm = pg.locator("[data-confirm]")
    await confirm.wait_for()
    await still(pg)
    asked = [await confirm.inner_text(), await pg.evaluate("document.activeElement?.textContent.trim()")]
    await confirm.get_by_role("button", name="删除", exact=True).click()
    await still(pg)
    ok(
        "D29 scheduled tasks: no name can't be saved, 25:00 turns red and doesn't take effect, filled in it saves and adds one row; deleting pops the confirmation “Delete scheduled task “每晚备份检查”?” “This can't be undone”, focus on “Cancel”, deleting only on “Delete”",
        empty and bad == ("true", True) and good and saved and "删除定时任务「每晚备份检查」？" in asked[0] and "删除后无法恢复" in asked[0] and asked[1] == "取消" and await listed() == 0,
        (empty, bad, good, saved, asked),
    )

    # D29b Run Now with the task's device offline: this run is recorded directly as “Failed: the device is offline”, not waiting for the device and not queued (2026-12-10)
    await fresh("module=tasks")
    # The task is in 实验室: the list shows one domain at a time (modules §1 “Domains”).
    await pg.evaluate(f"{st}.setDomain('lab')")
    await settled(pg)
    await pg.get_by_role("navigation", name="定时任务").locator("li", has_text="夜间基准测试").click()
    await settled(pg)
    runs = pg.get_by_role("region", name="运行记录").locator("li")
    before = await runs.count()
    await pg.get_by_role("button", name="立即运行").click()
    await settled(pg)
    after = (await runs.count(), (await runs.first.inner_text()).strip())
    ok(
        "D29b Run Now on “夜间基准测试” (build-02 offline): one more run record, directly “Failed: the device is offline”, not shown as running",
        after[0] == before + 1 and "失败：设备离线" in after[1],
        (before, after),
    )

    # D29c Run Now on a task sent to an existing session whose device is offline: likewise recorded as failed directly, the session not turned running
    await fresh("module=tasks&data=worst&conn=machine")
    await pg.evaluate(f"{st}.setDomain('lab')")
    await settled(pg)
    await pg.get_by_role("navigation", name="定时任务").locator("li", has_text="夜间全量回归测试").click()
    await settled(pg)
    # The sample has w049 running already; stop it first so a run that marks it running shows.
    await pg.evaluate("window.coveDebug.simulate('w049', 'stopped')")
    await settled(pg)
    w049 = f"{st}.snap.sessions.find(s => s.id === 'w049').phase"
    runs = pg.get_by_role("region", name="运行记录").locator("li")
    before = (await runs.count(), await pg.evaluate(w049))
    await pg.get_by_role("button", name="立即运行").click()
    await settled(pg)
    after = (await runs.count(), (await runs.first.inner_text()).strip(), await pg.evaluate(w049))
    ok(
        "D29c Run Now on “夜间全量回归测试” (sent to w049, its m1 offline): one more run record, directly “Failed: the device is offline”, the session state unchanged",
        after[0] == before[0] + 1 and "失败：设备离线" in after[1] and before[1] == after[2] == "stopped",
        (before, after),
    )

    # D30 settings: changing the language switches at once, no restart; switching back to sessions from the icon rail returns to the same session, draft kept
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator(".bottom-area textarea").fill("草稿别丢")
    await pg.evaluate(f"{st}.openSettings('general')")
    await pg.get_by_role("button", name="语言").click()
    await pg.get_by_role("menuitem", name="English").click()
    await settled(pg)
    english = await pg.get_by_role("button", name="Language").count()
    # No “‹ Settings” anymore (feedback 6): the rail switches back to the sessions.
    await pg.get_by_role("navigation", name="Modules").get_by_role("button", name="Sessions").click()
    await settled(pg)
    box = pg.locator(".bottom-area textarea")
    kept = (await pg.evaluate(f"{st}.detail"), await box.input_value() if await box.count() else None)
    ok(
        "D30 switching to English in settings: at once; switching back to sessions from the icon rail returns to the same session, draft kept",
        english == 1 and kept[0].get("id") == "s04" and kept[1] == "草稿别丢",
        (english, kept),
    )


    # D32 tool rows: every row opens to show details; long output uses “Show all”; the expanded state survives scrolling out and switching sessions (feedback 3 §1)
    await fresh()

    async def opened(sid: str):
        await pg.evaluate(f"{st}.openSession('{sid}')")
        await settled(pg)
        fold = pg.locator("main button[aria-expanded=false]:has-text('用时')")
        for _ in range(10):
            if await fold.count() == 0:
                break
            await fold.first.click()
        await open_groups(pg)

    async def expand(key: str) -> str:
        row = pg.locator(f"[data-step='{key}']")
        if await row.count() == 0:
            return ""
        if await row.get_attribute("aria-expanded") != "true":
            await row.click()
        detail = pg.locator(f"[data-detail='{key}']")
        return await detail.inner_text() if await detail.count() else ""

    kinds = {}
    await opened("s01")
    rows = await pg.evaluate("[...document.querySelectorAll('main [data-step]')].map(e => e.tagName)")
    kinds["run"] = await expand("s01/0/3")
    kinds["edit"] = await expand("s01/0/4")
    kinds["read"] = await expand("s01/0/1")
    kinds["search"] = await expand("s01/0/0")
    await opened("s12")
    kinds["write"] = await expand("s12/0/0")
    # Chromium inserts a newline in innerText between the two inline pieces of a MiddleText path.
    write_title = pg.locator("[data-detail='s12/0/0'] a[data-file='docs/guide/02-sync.md']")
    write_path = await write_title.count() == 1 and await write_title.evaluate("""el => {
        const [head, tail] = el.firstElementChild.children;
        return el.textContent === el.title && el.title === el.dataset.file && head?.offsetWidth > 0 && tail?.offsetWidth > 0 &&
            head.getBoundingClientRect().top === tail.getBoundingClientRect().top;
    }""")
    await opened("s07")
    kinds["fetch"] = await expand("s07/1/2")
    await opened("s03")
    kinds["failed"] = await expand("s03/1/1")
    failed_red = await pg.locator("[data-detail='s03/1/1'] .text-err").count()
    await opened("s15")
    kinds["mcp"] = await expand("s15/0/1")
    await opened("s05")
    kinds["other"] = await expand("s05/0/2")
    expect = {
        "run": ["$ bun test test/retry.test.ts", "退出码 1", "0.4 秒"],
        "edit": ["src/retry.ts", "Full jitter"],
        "read": ["src/queue/worker.ts", "第 30–75 行", "全文"],
        "search": ["backoff", "在 src/ test/ 里", "src/queue/worker.ts:42"],
        "write": ["# 第二章：第一次同步"],
        "fetch": ["https://nodejs.org/api/vm.html", "not a security mechanism"],
        "failed": ["404 (Not Found)"],
        "mcp": ["include_archived", '"name": "preview"'],
        "other": ["5433", "closed: nothing is listening"],
    }
    missing = {k: [w for w in words if w not in kinds[k]] for k, words in expect.items()}
    ok(
        "D32 tool rows: every row is a button; nine kinds of tool open to their details (command and exit code, diff, file and lines, hits, input and output, the raw error in red)",
        rows and set(rows) == {"BUTTON"} and len(rows) == 6 and write_path and not any(missing.values()) and failed_red == 1,
        (rows, {k: v for k, v in missing.items() if v}, write_path, failed_red),
    )

    # Long output: the first 20 lines, “Show all 43 lines” expands in place
    await opened("s11")
    await expand("s11/0/3")
    out_lines = "(() => { const pre = document.querySelector(\"[data-detail='s11/0/3'] pre\"); return pre ? pre.textContent.split('\\n').length - 1 : -1; })()"
    before_lines = await pg.evaluate(out_lines)
    more = pg.locator("[data-detail='s11/0/3'] button", has_text="展开全部")
    more_text = await more.inner_text() if await more.count() else ""
    if await more.count():
        await more.click()
    after_lines = await pg.evaluate(out_lines)
    more_left = await more.count()
    ok(
        "D32 long output shows the first 20 lines, “Show all 43 lines” expands all 43 in place",
        before_lines == 20 and more_text == "展开全部 43 行" and after_lines == 43 and more_left == 0,
        (before_lines, more_text, after_lines, more_left),
    )

    # Expanded state: scrolled to the top and back, or switched sessions and back, it's still open; Return / Space toggles
    await opened("s01")
    await expand("s01/0/3")
    await pg.evaluate("document.querySelector('.conversation-scroll').scrollTop = 0")
    await settled(pg)
    await pg.evaluate("document.querySelector('.conversation-scroll').scrollTop = 1e6")
    await settled(pg)
    after_scroll = await pg.locator("[data-step='s01/0/3']").get_attribute("aria-expanded")
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    back = pg.locator("[data-step='s01/0/3']")
    after_switch = (await back.get_attribute("aria-expanded")) if await back.count() else None
    detail_back = await pg.locator("[data-detail='s01/0/3']").count()
    key_toggles = []
    if await back.count():
        await back.focus()
        await pg.keyboard.press("Enter")
        key_toggles.append(await back.get_attribute("aria-expanded"))
        await pg.keyboard.press("Space")
        key_toggles.append(await back.get_attribute("aria-expanded"))
    ok(
        "D32 an expanded tool row stays open after scrolling out of view and after switching sessions and back; Return and Space toggle",
        after_scroll == "true" and after_switch == "true" and detail_back == 1 and key_toggles == ["false", "true"],
        (after_scroll, after_switch, detail_back, key_toggles),
    )

    # An edit only expands the diff in place (files.md §4): the detail has no “Open in right panel” or “View full text”, and the turn's end has no “Changed N files … View changes” card
    edit_text = await expand("s01/0/4")
    end_card = await pg.locator("main").get_by_text("查看改动").count() + await pg.locator("main").get_by_text("修改了").count()
    ok(
        "D32 an edit only expands in place: no “Open in right panel” or “View full text”, no changes card at the turn's end; the right panel isn't open",
        "src/retry.ts" in edit_text and "在右侧打开" not in edit_text and "查看全文" not in edit_text and end_card == 0 and await pg.evaluate(f"{st}.reader") is None,
        (edit_text[:80], end_card),
    )

    # D33 the sidebar's three levels indent one cell each with no guide lines; all three are 14, the level shown by weight and color (feedback 3 §2, feedback 5 §1)
    await fresh()
    await pg.mouse.move(900, 400)
    tree = await pg.evaluate(TREE_LEVELS)
    text, text2 = await pg.evaluate(COLOR_OF.format("var(--color-text)")), await pg.evaluate(COLOR_OF.format("var(--color-text2)"))
    ok(
        "D33 the sidebar's three levels each have their own left edge, stepping right (session marks aligned with branch names); all three are 14, repository 600 text, branch 500 text2, session 400 text (idle text2); branch rows and session rows are both 30 high; no guide lines",
        tree["repo"]["x"] < tree["branch"]["x"] < tree["session"]["x"]
        and abs(tree["session"]["x"] - tree["branchName"]) <= 1
        and tree["repo"]["size"] == tree["branch"]["size"] == tree["session"]["size"] == 14
        and (tree["repo"]["weight"], tree["branch"]["weight"], tree["session"]["weight"]) == (600, 500, 400)
        and (tree["repo"]["color"], tree["branch"]["color"]) == (text, text2) and set(tree["sessionColors"]) == {text, text2}
        and tree["branch"]["height"] == tree["session"]["height"] == 30
        and tree["lines"] == 0,
        (tree, text, text2),
    )

    # D36 the repository arrow is followed by a folder icon; a branch row has no branch icon, the arrow always first, right when collapsed and down when expanded; no branch icons anywhere else either (feedback 5 §2)
    key = await pg.evaluate("document.querySelector('#session-tree [role=treeitem][aria-level=\"2\"][aria-expanded=\"true\"]').dataset.rowKey")
    row = pg.locator(f'#session-tree [data-row-key="{key}"]')
    await row.click()
    await settled(pg)
    turned = "(r) => { const cs = getComputedStyle(r.querySelector('svg')); return [r.getAttribute('aria-expanded'), cs.transform !== 'none' || (cs.rotate || 'none') !== 'none']; }"
    folded = await row.evaluate(turned)
    await row.click()
    await settled(pg)
    opened = await row.evaluate(turned)
    await pg.evaluate(f"{st}.openSession('s10')")
    await settled(pg)
    subline = await pg.evaluate("document.querySelectorAll('#root .lucide-git-branch, #root .lucide-folder-git-2').length")
    await fresh("module=tasks")
    tasks = await pg.evaluate("document.querySelectorAll('#root .lucide-git-branch, #root .lucide-folder-git-2').length")
    ok(
        "D36 the repository row is the arrow then a plain folder icon; a branch row starts with the arrow (down when expanded, right when collapsed, turning on a click) with no branch icon; no branch icons in the sidebar, the title bar's subrow or scheduled tasks",
        tree["repo"]["icon"] == {"name": "lucide-chevron-right", "turned": True} and tree["repo"]["x"] < tree["repo"]["folder"]
        and tree["branch"]["icon"] == {"name": "lucide-chevron-right", "turned": True}
        and tree["collapsed"] == {"name": "lucide-chevron-right", "turned": False}
        and folded == ["false", False] and opened == ["true", True]
        and tree["branchIcons"] == subline == tasks == 0,
        (tree["repo"]["icon"], tree["branch"]["icon"], tree["collapsed"], folded, opened, tree["branchIcons"], subline, tasks),
    )

    # D37 desktop interface type sizes are 12, 13, 14, 15, 18, body text, bubbles and input use 15, headings have their own 20/18/16/15
    # (foundations §Type “Conversation body”, 2026-12-10); checked screen by screen: home, session and cards, reader, scheduled tasks, devices, settings, new session page (feedback 5 §1)
    seen = {}
    screens = [
        ("", []),
        ("", [f"{st}.openSession('s14')"]),
        ("", [f"{st}.openSession('s01')"]),
        ("module=tasks", []),
        ("module=devices&domain=lab", [f"{st}.openDrawer({{ kind: 'card', role: 'hub', id: 'studio' }})"]),
        ("module=devices&domain=lab", [f"{st}.openDrawer({{ kind: 'card', role: 'node', id: 'build-01', page: 'agents' }})"]),
        ("module=settings", [f"{st}.openSettings('general')"]),
        ("", [f"{st}.newSession(null)"]),
        ("", [f"{st}.openSession('s01')", "document.querySelector('button[aria-label=文件]').click()"]),
        ("", [f"{st}.openSession('s07')", f"{st}.openReader({{ kind: 'plan', id: 's07' }})"]),
    ]
    for query, steps in screens:
        await fresh(query)
        for step in steps:
            await pg.evaluate(step)
            await settled(pg)
        for size, samples in (await pg.evaluate(TYPE_SCAN)).items():
            seen.setdefault(size, samples)
    ui = {k for k in seen if not k.startswith("md-heading ")}
    headings = {k.removeprefix("md-heading ") for k in seen if k.startswith("md-heading ")}
    ok(
        "D37 checked screen by screen, the desktop has only five interface sizes: 12, 13, 14, 15, 18; conversation body headings use only 20, 18, 16, 15",
        ui == {"12px", "13px", "14px", "15px", "18px"} and headings and headings <= {"20px", "18px", "16px", "15px"},
        seen,
    )

    # D38 the icon rail switches modules (feedback 6): the domain mark on top, sessions, scheduled tasks and devices below it, at the bottom your avatar in the current domain (clicking opens settings); the current module filled sel; the sidebar's content follows, with no “‹ Settings”
    await fresh()
    sel = await pg.evaluate(COLOR_OF.format("var(--color-sel)"))
    def rail_nav():
        return pg.get_by_role("navigation", name="模块")

    before = await pg.evaluate(f"{st}.detail")
    home = await pg.evaluate(RAIL)
    session_side = await pg.get_by_role("navigation", name="会话").evaluate(
        "(n) => ({ buttons: [...n.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()), tree: !!n.querySelector('#session-tree') })"
    )
    await rail_nav().get_by_role("button", name="定时任务").click()
    await settled(pg)
    tasks_rail = await pg.evaluate(RAIL)
    task_rows = await pg.get_by_role("navigation", name="定时任务").locator("li").count()
    task_main = await pg.locator("main h1").first.inner_text()
    await rail_nav().get_by_role("button", name="设置").click()
    await settled(pg)
    settings_rail = await pg.evaluate(RAIL)
    groups = await pg.get_by_role("navigation", name="设置").get_by_role("button").all_inner_texts()
    backs = await pg.get_by_role("navigation", name="设置").get_by_role("button", name="返回").count()
    await rail_nav().get_by_role("button", name="会话").click()
    await settled(pg)
    after = await pg.evaluate(f"{st}.detail")
    names = [x["title"] for x in home["items"]]
    ok(
        "D38 the icon rail is 52 wide at the far left: the domain mark (28, tooltip the domain name) on top, then sessions, scheduled tasks, devices, and settings at the bottom (your avatar in the current domain, 28, not a gear); 36 square, icons 18, tooltips only names; the current module filled sel; the sidebar follows with sessions / the scheduled task list (current domain only) / settings' four groups, settings having no “Back”; the session sidebar has no entries for scheduled tasks or settings; switching back to sessions returns to the same session",
        home["rail"] == {"left": 0, "width": 52}
        and home["domain"] is not None and home["domain"]["title"] == "工坊" and home["domain"]["text"] == "工" and home["domain"]["icon"] == 28
        and names == ["会话", "定时任务", "设备", "设置"]
        and all(x["w"] == x["h"] == 36 for x in [home["domain"], *home["items"]])
        and [x["icon"] for x in home["items"]] == [18, 18, 18, 28] and home["items"][3]["avatar"] == "M"
        and [x["current"] for x in home["items"]] == ["page", None, None, None]
        and home["items"][0]["bg"] == sel and home["items"][1]["bg"] == "rgba(0, 0, 0, 0)"
        and home["sidebar"] == ["会话"] and session_side["tree"]
        and "搜索" in session_side["buttons"] and "新会话" in session_side["buttons"]
        and not any(b in session_side["buttons"] for b in ("定时任务", "设置"))
        and tasks_rail["sidebar"] == ["定时任务"] and [x["current"] for x in tasks_rail["items"]] == [None, "page", None, None] and task_rows == 4 and task_main == "依赖巡检"
        and settings_rail["sidebar"] == ["设置"] and [x["current"] for x in settings_rail["items"]] == [None, None, None, "page"] and len(groups) == 4 and groups[0].split("\n")[-1] == "账号" and backs == 0
        and after == before,
        (home, session_side, tasks_rail["sidebar"], task_rows, task_main, settings_rail["sidebar"], groups, backs, before, after),
    )

    # D39 the icon rail's dots (current domain only): sessions take the most urgent (needs-action amber before error red, nothing if neither); scheduled tasks show a red dot when the latest run failed and hasn't been seen, gone once opened
    await fresh()
    dot = lambda i: pg.evaluate(f"({RAIL}).items[{i}].dot")  # noqa: E731
    first = await dot(0)
    ids = await pg.evaluate(f"{st}.snap.sessions.filter((x) => {st}.snap.machines.find((m) => m.id === x.machine)?.domain === {st}.domain).map((x) => x.id)")
    for sid in ids:
        await pg.evaluate(f"window.coveDebug.simulate('{sid}', 'running')")
    calm = await dot(0)
    await pg.evaluate(f"window.coveDebug.simulate('{ids[0]}', 'failed')")
    failed = await dot(0)
    await pg.evaluate(f"window.coveDebug.simulate('{ids[1]}', 'asking')")
    asking = await dot(0)
    tasks_dot = [await dot(1)]
    await rail_nav().get_by_role("button", name="定时任务").click()
    side = pg.get_by_role("navigation", name="定时任务")
    for name in ("每周集成测试", "依赖巡检"):
        await side.get_by_role("button", name=name).click()
        await settled(pg)
        tasks_dot.append(await dot(1))
    ok(
        "D39 the sessions dot (current domain): amber when a session needs action; no dot when all running; red when one errored; amber again when another needs action. Scheduled tasks: a task in the current domain whose latest run failed and is unseen gets a red dot, gone once seen and not relit by seeing another (failed tasks in other domains don't count here)",
        (first, calm, failed, asking) == ("needs_you", None, "error", "needs_you") and tasks_dot == ["error", None, None],
        (first, calm, failed, asking, tasks_dot),
    )

    # D40 collapsing the sidebar (button or ⌘\): only the icon rail remains, and under the hairline in the sessions module are the marks of sessions needing action or errored, at most 4, more writing “+N”; clicking a mark opens that session
    await fresh()
    urgent = int(re.search(r"(\d+) 个会话", (await pg.evaluate(RAIL))["items"][0]["label"]).group(1))
    await pg.get_by_role("button", name="收起侧栏").click()
    await settled(pg)
    folded = await pg.evaluate(RAIL)
    title_left = await pg.evaluate("Math.round(document.querySelector('main header button, main header [role=button], main header h1, main header span:not([aria-hidden])').getBoundingClientRect().left)")
    toggle_right = await pg.evaluate("Math.round(document.querySelector('[aria-label=\"展开侧栏\"]').getBoundingClientRect().right)")
    await pg.get_by_role("navigation", name="模块").locator("section button").first.click()
    await settled(pg)
    opened = await pg.evaluate(f"{st}.detail.id")
    first_mark = folded["marks"][0]["title"] if folded["marks"] else None
    opened_title = await pg.evaluate(f"{st}.snap.sessions.find((x) => x.id === {st}.detail.id)?.title")
    await pg.get_by_role("button", name="展开侧栏").click()
    await settled(pg)
    back = await pg.evaluate(RAIL)
    await pg.locator("main").click(position={"x": 400, "y": 300})
    await pg.keyboard.press("Meta+Backslash")
    await settled(pg)
    by_key = (await pg.evaluate(RAIL))["sidebar"]
    ok(
        "D40 collapsing the sidebar leaves only the icon rail: under the hairline are the marks of sessions needing action or errored, at most 4 with the rest writing “+N”, needs-action first; the main area's title gives way to the traffic lights and the expand button; clicking a mark opens that session; expanding back folds the marks; ⌘\\ collapses too",
        folded["sidebar"] == [] and len(folded["marks"]) == min(4, urgent) and folded["more"] == ([f"+{urgent - 4}"] if urgent > 4 else [])
        and folded["marks"][0]["attention"] == "needs_you" and title_left >= toggle_right
        and opened_title == first_mark and back["sidebar"] == ["会话"] and back["marks"] == [] and by_key == [],
        (urgent, folded, title_left, toggle_right, opened, first_mark, back["sidebar"], by_key),
    )

    # D41 width: above 1024 three columns; 720–1023 keeps the icon rail with the sidebar folded, pressing it covers the main area; below 720 the icon rail folds too, opened by the top-left button
    await fresh()
    await pg.set_viewport_size({"width": 900, "height": 800})
    await settled(pg)
    medium = await pg.evaluate(RAIL)
    await pg.get_by_role("button", name="展开侧栏").click()
    await still(pg)
    over = await pg.evaluate("(() => { const n = document.querySelector('.sidebar-overlay nav'); return n && [n.getAttribute('aria-label'), Math.round(n.getBoundingClientRect().left)]; })()")
    await pg.mouse.click(700, 300)
    await still(pg)
    gone = await pg.locator(".sidebar-overlay").count()
    await pg.set_viewport_size({"width": 680, "height": 800})
    await settled(pg)
    narrow = await pg.evaluate(RAIL)
    await pg.get_by_role("button", name="打开导航").first.click()
    await still(pg)
    drawer = await pg.evaluate(RAIL)
    await pg.get_by_role("navigation", name="模块").get_by_role("button", name="定时任务").click()
    await still(pg)
    picked = (await pg.evaluate(f"{st}.module"), (await pg.evaluate(RAIL))["rail"])
    await pg.set_viewport_size({"width": 1280, "height": 800})
    await settled(pg)
    wide = await pg.evaluate(RAIL)
    ok(
        "D41 at 900 wide: the icon rail present, the sidebar folded, pressing covers the main area (starting at the icon rail's right edge), clicking the main area folds it back; at 680 wide: the icon rail folds too, called out by the top-left button, folding back after picking scheduled tasks; back at 1280 all three columns are there",
        medium["rail"] is not None and medium["sidebar"] == [] and over == ["会话", 52] and gone == 0
        and narrow["rail"] is None and drawer["rail"] is not None and picked == ("tasks", None)
        and wide["rail"] is not None and wide["sidebar"] == ["定时任务"],
        (medium["sidebar"], over, gone, narrow, drawer.get("rail"), picked, wide["sidebar"]),
    )

    # D34 the highlight color goes only to switches (feedback 3 §3, changed by feedback 8): switches use the system accent; check marks, focus rings, buttons and the sidebar's current row are neutral; the selection is filled sel
    await fresh("module=settings")
    await pg.click("text=通知 >> nth=0")
    accent = await pg.evaluate(COLOR_OF.format("var(--color-system-accent)"))
    switch = await pg.evaluate("getComputedStyle(document.querySelector('.switch[data-checked]')).backgroundColor")
    ring = await pg.evaluate(COLOR_OF.format("var(--color-ring)"))
    await pg.evaluate(f"{st}.setAccent('purple')")
    await settled(pg)
    purple = await pg.evaluate("getComputedStyle(document.querySelector('.switch[data-checked]')).backgroundColor")
    elsewhere = await pg.evaluate(SYSTEM_SCAN)
    ok(
        "D34 a switch on is the system accent (system blue by default), following the dev panel's purple; the focus ring is neutral grey; nothing outside switches uses the system accent",
        switch == accent == "rgb(10, 132, 255)" and purple not in (accent, "rgba(0, 0, 0, 0)") and ring in ("rgba(255, 255, 255, 0.32)", "rgba(12, 16, 24, 0.3)") and elsewhere == [],
        (switch, accent, ring, purple, elsewhere),
    )
    await fresh()
    await pg.evaluate(f"{st}.openSession('s15')")
    await settled(pg)
    await pg.mouse.move(0, 0)
    await settled(pg)
    opt = await pg.evaluate(OPTION_LOOK)
    neutral = await pg.evaluate(COLOR_OF.format("var(--color-accent)"))
    elsewhere = await pg.evaluate(SYSTEM_SCAN)
    primary = await pg.evaluate("getComputedStyle([...document.querySelectorAll('.bottom-area button')].find(b => b.textContent.trim() === '提交')).backgroundColor")
    current = await pg.evaluate("getComputedStyle(document.querySelector('#session-tree [aria-selected=\"true\"]')).backgroundColor")
    ok(
        "D34 the selected option is filled sel with no outline on either the selected or unselected; the check mark is neutral (text color); the primary button, the sidebar's current row and the whole form card use no system accent",
        opt["checkedBg"] == await pg.evaluate(COLOR_OF.format("var(--color-sel)")) and opt["checkedRing"] == opt["otherRing"] == "none"
        and opt["mark"] == neutral and primary != accent and current != accent and elsewhere == [],
        (opt, neutral, primary, current, elsewhere),
    )
    # The app's own window: the main process hands over the OS accent, and its changes.
    app = await browser.new_page(viewport={"width": 1280, "height": 800})
    await app.add_init_script(FAKE_ELECTRON)
    await app.goto(f"{base}?panel=0&module=settings")
    await app.wait_for_selector("#root > *")
    await app.click("text=通知 >> nth=0")
    first = await app.evaluate("getComputedStyle(document.querySelector('.switch[data-checked]')).backgroundColor")
    await app.evaluate("window.__accent('#5856D6')")
    changed = await app.evaluate("getComputedStyle(document.querySelector('.switch[data-checked]')).backgroundColor")
    await app.evaluate("window.__accent(null)")
    none = await app.evaluate("getComputedStyle(document.querySelector('.switch[data-checked]')).backgroundColor")
    ok("D34 in Electron switches use the accent the system gives, following the system, falling back to system blue without one", (first, changed, none) == ("rgb(255, 45, 85)", "rgb(88, 86, 214)", "rgb(10, 132, 255)"), (first, changed, none))
    await app.close()

    # D35 the card follows Codex (feedback 4): one box of its own above the composer, no amber; numbered rows, the keyboard, × to answer nothing for the whole group; text no larger than 13
    await fresh()
    await pg.evaluate(f"{st}.openSession('s14')")
    await settled(pg)
    look = await pg.evaluate(CARD_LOOK)
    ok(
        "D35 the card is one box of its own above the composer: same width, 8 apart, corner radius 16, a thin border; nothing outside status dots is amber; text in the card is no larger than 13, the first row 12",
        look["above"] and look["gap"] == 8 and look["sameWidth"] and look["radius"] == "16px" and look["shadow"] and look["amber"] == [] and look["biggest"] <= 13 and look["head"] == 12,
        look,
    )
    rows = pg.locator(".ask-card [data-choice]")
    first = await pg.evaluate("document.activeElement === document.querySelector('.ask-card [data-choice]')")
    numbers = await pg.locator(".ask-card .index-box").all_inner_texts()
    await pg.keyboard.press("ArrowDown")
    second = await pg.evaluate("document.activeElement === document.querySelectorAll('.ask-card [data-choice]')[1]")
    await pg.keyboard.press("Enter")
    await settled(pg)
    position = await pg.locator(".ask-card").inner_text()
    ok("D35 focus starts on item 1, numbers drawn on the screen, ↓ moves to item 2, Return picks it, and a single choice moves to the next question", first and numbers[:3] == ["1", "2", "3"] and second and "2 / 3" in position, (first, numbers, second, position[:40]))
    await pg.keyboard.press("1")
    await pg.keyboard.press("3")
    await pg.mouse.move(0, 0)
    await settled(pg)
    ticked = await pg.evaluate(
        "(() => { const r = [...document.querySelectorAll('.ask-card [data-choice]')]; const on = r.filter((x) => x.getAttribute('aria-checked') === 'true'); const off = r.find((x) => x.getAttribute('aria-checked') === 'false'); const cs = (el) => getComputedStyle(el); return { n: on.map((x) => r.indexOf(x)), boxes: on.map((x) => cs(x.querySelector('.index-box')).backgroundColor), fills: on.map((x) => cs(x).backgroundColor), arrows: on.map((x) => cs(x.querySelector('svg:last-child')).visibility), number: on[0].querySelector('.index-box').textContent, offBox: cs(off.querySelector('.index-box')).backgroundColor, offRing: cs(off.querySelector('.index-box')).boxShadow, offFill: cs(off).backgroundColor }; })()"
    )
    neutral = await pg.evaluate(COLOR_OF.format("var(--color-accent)"))
    fill = await pg.evaluate(COLOR_OF.format("var(--color-fill2)"))
    selected = await pg.evaluate(COLOR_OF.format("var(--color-sel)"))
    blue = await pg.evaluate(SYSTEM_SCAN)
    ok(
        "D35 a multiple choice with number keys checks items 1 and 3: both rows look selected (filled sel, number square inverted, → at the row end, the number still written); unselected number squares are fill2 with no outline; the card has no system accent",
        ticked["n"] == [0, 2] and ticked["boxes"] == [neutral, neutral] and ticked["fills"] == [selected, selected] and ticked["arrows"] == ["visible", "visible"] and ticked["number"] == "1"
        and ticked["offBox"] == fill and ticked["offRing"] == "none" and ticked["offFill"] == "rgba(0, 0, 0, 0)" and blue == [],
        (ticked, neutral, fill, blue),
    )
    await pg.locator(".ask-card", has_text="2 / 3").get_by_role("button", name="上一题").click()
    back = await pg.evaluate("[...document.querySelectorAll('.ask-card [data-choice]')].map((x) => x.getAttribute('aria-checked'))")
    await pg.get_by_role("button", name="下一题").click()
    again = await pg.evaluate("[...document.querySelectorAll('.ask-card [data-choice]')].map((x) => x.getAttribute('aria-checked'))")
    await pg.get_by_role("button", name="下一步").click()
    await settled(pg)
    secret = pg.locator(".ask-card input")
    hint = await secret.get_attribute("placeholder")
    kind = await secret.get_attribute("type")
    await secret.fill("s3cret-token")
    await secret.press("Enter")
    await settled(pg)
    answers = [x for x in await log("answer") if x["session"] == "s14"]
    ok("D35 ‹ back to the previous question still shows what was picked, › returns with the check still there; the last question's text is masked, Return submits once", back[1] == "true" and again[:3] == ["true", "false", "true"] and kind == "password" and len(answers) == 1 and answers[0]["choice"] == "answers", (back, again, kind, answers))
    await pg.evaluate(f"{st}.openSession('s10')")
    await settled(pg)
    hint = await pg.locator(".ask-card input").get_attribute("placeholder")
    await pg.get_by_role("button", name="不回答").click()
    await still(pg)
    answers = [x for x in await log("answer") if x["session"] == "s10"]
    conv = await pg.locator("main").inner_text() if await pg.locator("main").count() else await pg.inner_text("body")
    ok("D35 the last row writes “Or write your own reply”; × answers nothing for the group: one decline sent, the card leaves, the receipt “Not answered”", hint == "或自行撰写回复" and [x["choice"] for x in answers] == ["decline"] and await pg.locator(".ask-card").count() == 0 and "未回答" in conv, (hint, answers))
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    labels = await pg.locator(".ask-card [data-choice]").all_inner_texts()
    tell = pg.locator(".ask-card input")
    await tell.fill("先跑一遍测试再推")
    await tell.press("Enter")
    await settled(pg)
    answers = [x for x in await log("answer") if x["session"] == "s01"]
    ok("D35 permission card: numbered rows Allow once / each scope / Deny; writing a sentence and pressing Return = deny with that sentence", labels[0].endswith("允许一次") and labels[-1].endswith("拒绝") and len(labels) >= 3 and [x["choice"] for x in answers] == ["deny"], (labels, answers))
    # D42 settings has only four items (Account, General, Notifications, About), no sections: “Account” first with a small avatar of you in the current domain; domains and devices live in the devices module, settings has no red dot; pages have no explanatory small text and no text buttons at row ends; General has two groups
    await fresh("module=settings")
    nav_info = await pg.evaluate(
        """(() => {
          const nav = document.querySelector('nav[aria-label="设置"]');
          const own = (b) => { const c = b.cloneNode(true); c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove()); return c.textContent.trim(); };
          const items = [...nav.querySelectorAll('[data-settings-nav]')].map(own);
          const seps = nav.querySelectorAll('hr').length;
          const dots = [...nav.querySelectorAll('[data-settings-nav]')].filter(b => b.querySelector('.dot')).map(b => [b.dataset.settingsNav, b.querySelector('.dot').dataset.result]);
          const lead = nav.querySelector('[data-settings-nav="account"] [data-avatar]')?.dataset.avatar ?? null;
          return { items, seps, dots, lead };
        })()"""
    )
    # Every page: no subtitle between header and first section/body, and no footnotes.
    no_subtitles = True
    for g in ("account", "general", "notifications", "about"):
        await pg.evaluate(f"{st}.openSettings('{g}')")
        await settled(pg)
        clean = await pg.evaluate(
            """(() => {
              const col = document.querySelector('main .max-w-page');
              const header = col?.querySelector('header');
              const next = header?.nextElementSibling;
              const headerPs = header ? header.querySelectorAll('p').length : 1;
              const okNext = next && (next.tagName === 'SECTION' || next.tagName === 'DIV');
              const rowEndTextBtns = [...col.querySelectorAll('section button')].filter(b => ['重命名', '撤销'].includes(b.textContent.trim())).length;
              return headerPs === 0 && Boolean(okNext) && rowEndTextBtns === 0;
            })()"""
        )
        if not clean:
            no_subtitles = False
            break
    await pg.evaluate(f"{st}.openSettings('general')")
    await settled(pg)
    gen_info = await pg.evaluate(
        """(() => {
          const secs = [...document.querySelectorAll('main section')];
          const titles = secs.map(s => s.querySelector('h2')?.textContent.trim() ?? null);
          const labels = [...document.querySelectorAll('main section > div > div > span:first-child')].map(e => e.textContent.trim());
          return { titles, labels };
        })()"""
    )
    ok(
        "D42 settings has four items: Account, General, Notifications, About, no sections, “Account” first; no domains and devices, diagnostics or activity log, and no red dot; no explanatory small text and no text buttons at row ends; General has two groups",
        nav_info["items"] == ["账号", "通用", "通知", "关于"]
        and nav_info["lead"] == "avatar-sm"
        and nav_info["seps"] == 0
        and nav_info["dots"] == []
        and no_subtitles
        and gen_info["titles"] == [None, "新会话"]
        and gen_info["labels"] == ["外观", "语言", "默认 agent"],
        (nav_info, no_subtitles, gen_info),
    )

    # D45 the keyboard focus ring never shows on two different items at once with the current item
    await fresh("module=settings")
    await pg.locator('[data-settings-nav="notifications"]').click()
    after_click = await pg.evaluate(
        """(() => ({
          cur: document.querySelector('[data-settings-nav][aria-current="page"]')?.dataset.settingsNav ?? null,
          fv: [...document.querySelectorAll('[data-settings-nav]')].filter(b => b.matches(':focus-visible')).map(b => b.dataset.settingsNav),
        }))()"""
    )
    await pg.locator('nav[aria-label="设置"] button').first.focus()
    await pg.keyboard.press("Tab")
    after_tab = await pg.evaluate(
        """(() => ({
          cur: document.querySelector('[data-settings-nav][aria-current="page"]')?.dataset.settingsNav ?? null,
          fv: [...document.querySelectorAll('[data-settings-nav]')].filter(b => b.matches(':focus-visible')).map(b => b.dataset.settingsNav),
        }))()"""
    )
    await pg.keyboard.press("ArrowDown")
    await settled(pg)
    after_arrow = await pg.evaluate(
        """(() => ({
          cur: document.querySelector('[data-settings-nav][aria-current="page"]')?.dataset.settingsNav ?? null,
          fv: [...document.querySelectorAll('[data-settings-nav]')].filter(b => b.matches(':focus-visible')).map(b => b.dataset.settingsNav),
        }))()"""
    )
    await pg.evaluate(f"{st}.openSettings('general')")
    await settled(pg)
    after_prog = await pg.evaluate(
        """(() => ({
          cur: document.querySelector('[data-settings-nav][aria-current="page"]')?.dataset.settingsNav ?? null,
          fv: [...document.querySelectorAll('[data-settings-nav]')].filter(b => b.matches(':focus-visible')).map(b => b.dataset.settingsNav),
        }))()"""
    )
    ok(
        "D45 a mouse click leaves no focus ring; with keyboard Tab / arrows and programmatic switches the focus ring is always on the current item, never two at once",
        after_click["cur"] == "notifications"
        and after_click["fv"] == []
        and after_tab["cur"] == "notifications"
        and after_tab["fv"] == ["notifications"]
        and after_arrow["cur"] == "about"
        and after_arrow["fv"] == ["about"]
        and after_prog["cur"] == "general"
        and (after_prog["fv"] == [] or after_prog["fv"] == ["general"]),
        (after_click, after_tab, after_arrow, after_prog),
    )

    # D46 Attachment limit: 500 MB by default, five sizes around it; the composer judges files by the domain's limit.
    attach_js = """((names) => {
      const input = document.querySelector('main input[type="file"]');
      const mb = 1024 * 1024;
      const files = [{ name: names[0], size: 60 * mb, type: '' }, { name: names[1], size: 501 * mb, type: '' }];
      Object.defineProperty(input, 'files', { configurable: true, get: () => files });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })"""
    tiles_js = "((names) => names.map((n) => document.querySelector(`main [title='${n}']`)?.textContent ?? null))"
    await fresh("")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await pg.evaluate(f"({attach_js})(['under.bin', 'over.bin'])")
    await settled(pg)
    at_default = await pg.evaluate(f"({tiles_js})(['under.bin', 'over.bin'])")
    await pg.evaluate(f"{st}.openDrawer({{ kind: 'card', role: 'hub', id: 'mini', page: 'connection' }})")
    await settled(pg)
    limit_btn = pg.get_by_role("button", name="单个附件上限")
    shown = (await limit_btn.inner_text()).strip()
    await limit_btn.click()
    await pg.locator('[role="menuitem"]').first.wait_for()
    sizes = await pg.evaluate("[...document.querySelectorAll('[role=\"menuitem\"]')].map((i) => [i.textContent.trim(), i.querySelector('svg') !== null])")
    gb = pg.locator('[role="menuitem"]', has_text="1 GB")
    if await gb.count() == 1:
        await gb.click()
    else:
        await pg.keyboard.press("Escape")
    await settled(pg)
    shown_after = (await limit_btn.inner_text()).strip()
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await pg.evaluate(f"({attach_js})(['under2.bin', 'over2.bin'])")
    await settled(pg)
    at_1gb = await pg.evaluate(f"({tiles_js})(['under2.bin', 'over2.bin'])")
    ok(
        "D46 the per-attachment limit defaults to 500 MB, choosing 100 MB, 250 MB, 500 MB, 1 GB or 2 GB; the composer judges “Too large” by the domain's limit, so 501 MB sends after switching to 1 GB",
        shown == "500 MB"
        and sizes == [["100 MB", False], ["250 MB", False], ["500 MB", True], ["1 GB", False], ["2 GB", False]]
        and shown_after == "1 GB"
        and at_default[0] is not None and "60 MB" in at_default[0]
        and at_default[1] is not None and "文件过大" in at_default[1]
        and at_1gb[0] is not None and "60 MB" in at_1gb[0]
        and at_1gb[1] is not None and "501 MB" in at_1gb[1],
        (shown, sizes, shown_after, at_default, at_1gb),
    )

    # D96 right-click switches an image's send mode; a click previews; removing one doesn't affect the other two.
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator("main input[type=file]").set_input_files([
        {"name": name, "mimeType": "image/png", "buffer": bytes(2048)}
        for name in ("shot.png", "keep.png", "remove.png")
    ])
    shot = pg.locator(".bottom-area .relative[title='shot.png']")
    dialogs = pg.locator("[data-image-preview]")
    await shot.click()
    await still(pg)
    opened = await dialogs.count()
    await pg.keyboard.press("Escape")
    await still(pg)
    choices = []
    for name, action in (("shot.png", "按文件发送"), ("shot.png", "按图片发送"), ("shot.png", "按文件发送"), ("remove.png", "移除")):
        await pg.locator(f".bottom-area .relative[title='{name}']").click(button="right")
        await settled(pg)
        choices.append(await pg.get_by_role("menuitem").all_inner_texts())
        if action not in choices[-1]:
            break
        await pg.get_by_role("menuitem", name=action).click()
        await still(pg)
    draft = (await shot.inner_text(), await shot.locator("img").count(), await shot.locator("button[aria-label^='按']").count())
    await pg.locator(".bottom-area textarea").press("Enter")
    await settled(pg)
    last = pg.locator("main [data-turn]").last
    sent_file = last.locator("[data-attachment-rows] [data-attachment='shot.png'][data-as=file]")
    sent = (await sent_file.inner_text(), await last.locator("[data-attachment='keep.png'][data-as=image] img").count(),
            await last.locator("[data-attachment='remove.png']").count())
    ok("D96 a click shows the large image, right-click sends as file or image, or removes; sending keeps each choice",
       opened == 1 and choices == [["按文件发送", "移除"], ["按图片发送", "移除"], ["按文件发送", "移除"], ["按文件发送", "移除"]]
       and draft == ("shot.png\n2.0 KB", 0, 0) and sent == ("shot.png\n2.0 KB", 1, 0)
       and [x["session"] for x in await log("send")] == ["s04"], (opened, choices, draft, sent))

    # D47 Feedback 9: a hairline down the rail's right edge, from under the window controls' row to the bottom, in every module and folded.
    rail_edge = """(() => {
      const rail = document.querySelector('.rail-item').closest('nav'), r = rail.getBoundingClientRect();
      const probe = document.createElement('i'); probe.style.color = 'var(--color-hair)'; document.body.append(probe);
      const hair = getComputedStyle(probe).color; probe.remove();
      const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-bar'));
      const edges = [...rail.querySelectorAll('*')].filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.width <= 1 && Math.abs(b.right - r.right) < 0.5 && getComputedStyle(el).backgroundColor === hair; })
        .map((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.top - r.top - bar), Math.round(r.bottom - b.bottom)]; });
      return edges;
    })()"""
    edges = {}
    await fresh("")
    edges["sessions"] = await pg.evaluate(rail_edge)
    # The modules' own cells: the domain mark above them opens a menu, not a module.
    modules = pg.locator('nav[aria-label="模块"] .rail-item:not([aria-haspopup])')
    await modules.nth(1).click()
    await settled(pg)
    edges["tasks"] = await pg.evaluate(rail_edge)
    await modules.nth(2).click()
    await settled(pg)
    edges["devices"] = await pg.evaluate(rail_edge)
    await modules.last.click()
    await settled(pg)
    edges["settings"] = await pg.evaluate(rail_edge)
    await modules.first.click()
    await pg.keyboard.press("Meta+Backslash")
    await settled(pg)
    folded_state = await pg.evaluate(f"{st}.sidebar")
    edges["folded"] = await pg.evaluate(rail_edge)
    ok(
        "D47 one hair vertical line on the icon rail's right, from below the traffic-light row to the bottom; present in all four modules (sessions, scheduled tasks, devices, settings) and with the sidebar folded",
        folded_state == "rail" and len(edges) == 5 and all(v == [[0, 0]] for v in edges.values()),
        (folded_state, edges),
    )

    # D48 Feedback 9: the actions at the top of the sessions sidebar (search, New Session) stay put above a hairline; the tree scrolls under it.
    tree_rule = """(() => {
      const tree = document.getElementById('session-tree'), side = tree.closest('nav');
      const probe = document.createElement('i'); probe.style.color = 'var(--color-hair)'; document.body.append(probe);
      const hair = getComputedStyle(probe).color; probe.remove();
      const add = [...side.querySelectorAll('button')].find((b) => b.textContent.trim() === '新会话').getBoundingClientRect();
      const t = tree.getBoundingClientRect(), w = side.getBoundingClientRect().width;
      const rules = [...side.querySelectorAll('hr')].map((h) => { const b = h.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; })
        .filter((b) => b.top >= add.bottom && b.bottom <= t.top);
      const hr = [...side.querySelectorAll('hr')].find((h) => { const b = h.getBoundingClientRect(); return b.top >= add.bottom && b.bottom <= t.top; });
      const look = hr ? { h: hr.getBoundingClientRect().height, wide: hr.getBoundingClientRect().width >= 0.8 * w, hair: getComputedStyle(hr).backgroundColor === hair } : null;
      return { n: rules.length, look, above: rules.length ? Math.round(rules[0].top - add.bottom) : null, below: rules.length ? Math.round(t.top - rules[0].bottom) : null,
        addTop: Math.round(add.top), ruleTop: rules.length ? Math.round(rules[0].top) : null, scroll: tree.scrollTop, scrolls: tree.scrollHeight > tree.clientHeight };
    })()"""
    await fresh("")
    await pg.set_viewport_size({"width": 1280, "height": 520})
    await settled(pg)
    await pg.evaluate("document.getElementById('session-tree').scrollTop = 0")
    await settled(pg)
    top_state = await pg.evaluate(tree_rule)
    await pg.evaluate("document.getElementById('session-tree').scrollTop = 400")
    await settled(pg)
    scrolled = await pg.evaluate(tree_rule)
    ok(
        "D48 one hair horizontal line (full width, 1px) below “New Session” in the sessions sidebar, separating it from the tree; the tree scrolls under the line, “New Session” and the line stay put",
        top_state["n"] == 1 and top_state["look"] == {"h": 1, "wide": True, "hair": True} and top_state["above"] >= 4 and top_state["below"] >= 4
        and scrolled["scrolls"] and scrolled["scroll"] > 0 and scrolled["addTop"] == top_state["addTop"] and scrolled["ruleTop"] == top_state["ruleTop"],
        (top_state, scrolled),
    )

    # D52 the whole interface says “device” (feedback 11): home, session page (offline devices too), new session page and device menu, every scheduled task and the new one, every settings page, each device card's drawer and second level,
    # text, screen-reader names and tooltips never say 机器, and never use the old session state names (changed on 2026-12-06 to 待处理, 待查看, 已完成, 运行中)
    seen = {}

    async def scan(where):
        seen[where] = await pg.evaluate(RETIRED_JS)

    await fresh("")
    await scan("首页")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await scan("会话页")
    await pg.evaluate(f"{st}.newSession(null)")
    await settled(pg)
    await scan("新会话页")
    # The first menu in the target bar is the device's (found by place, not by name: the name is what is checked).
    await pg.locator("main [aria-haspopup='menu']").first.click()
    await pg.locator('[role="menuitem"]').first.wait_for()
    await scan("新会话的设备菜单")
    await pg.keyboard.press("Escape")
    await fresh("conn=machine")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await scan("设备离线的会话")
    await fresh("module=tasks")
    rows = pg.get_by_role("navigation", name="定时任务").locator("li button")
    for i in range(await rows.count()):
        await rows.nth(i).click()
        await settled(pg)
        await scan(f"定时任务 {i + 1}")
    await pg.get_by_role("button", name="新建定时任务").first.click()
    await settled(pg)
    await scan("新建定时任务")
    await fresh("module=settings")
    for g in ("account", "general", "notifications", "about"):
        await pg.evaluate(f"{st}.openSettings('{g}')")
        await settled(pg)
        await scan(f"设置 {g}")
    pages = {"hub": ("backup", "connection"), "node": ("agents",), "client": ()}
    for dom in ("studio", "lab"):
        await fresh(f"module=devices&domain={dom}")
        await scan(f"设备 {dom}")
        for card in await pg.evaluate("[...document.querySelectorAll('[data-card]')].map((c) => c.dataset.card)"):
            role, dev = card.split(":")
            for page in (None, *pages[role]):
                target = f", page: '{page}'" if page else ""
                await pg.evaluate(f"{st}.openDrawer({{ kind: 'card', role: '{role}', id: '{dev}'{target} }})")
                await settled(pg)
                await scan(f"设备 {dom} {card} {page or ''}")
        for kind in ("addNode", "pairClient", "joinDomain"):
            await pg.evaluate(f"{st}.openDrawer({{ kind: '{kind}' }})")
            await settled(pg)
            await scan(f"设备 {dom} {kind}")
    hits = {k: v for k, v in seen.items() if v}
    ok("D52 the desktop interface has no 机器 and no old session state names (需要你, 等你, 做完未看, 做完, 工作中): home, session page, new session page and device menu, offline devices, scheduled tasks, every settings page, each device card's drawer and second level, Add and Join (text, screen-reader names, tooltips)", len(seen) > 40 and not hits, (len(seen), hits))

    # D57 pasting something that isn't a pairing link shows one red line in place; a correct paste first writes “Connecting” and connects into the sessions module; the link's code is one-time and not checked here
    await fresh("first=1")
    field = pg.locator("[data-direct-connect] input").first
    await field.fill("https://example.invalid/connect?code=W4RT9KQP")
    await field.press("Enter")
    await settled(pg)
    d_bad = await pg.locator("[data-connect-status]").first.inner_text()
    valid = "cove://connect?v=1&hub=0190a8f0-0000-7000-8000-000000000005&fp=" + "A" * 43 + "%3D&addr=garage.tail-c3d4.ts.net%3A7443&code=cvt_TEST123"
    await field.fill(valid)
    await field.press("Enter")
    await settled(pg)
    d_connecting = await pg.locator("[data-connect-status]").first.inner_text()
    await pg.wait_for_function("() => document.querySelector('[data-direct-connect]') === null")
    d_home = await pg.evaluate("document.querySelector('#session-tree') !== null")
    ok(
        "D57 pasting a non-pairing link on desktop shows “Invalid pairing link” in place; pasting a valid link first shows “Connecting” and connects into the sessions module",
        d_bad == "无效的配对链接" and d_connecting == "正在连接" and d_home,
        (d_bad, d_connecting, d_home),
    )

    # D58 a new pairing link arriving from outside on first launch: the form reconnects by the link, not only honoring the first
    await fresh("first=1")
    bad = "cove://connect?v=1&hub=nope"
    good = "cove://connect?v=1&hub=0190a8f0-0000-7000-8000-000000000005&fp=" + "A" * 43 + "%3D&addr=garage.tail-c3d4.ts.net%3A7443&code=cvt_TEST123"
    await pg.evaluate(f"import('/src/settings/store.ts').then((m) => m.useSettings.setState({{ pendingLink: {bad!r} }}))")
    await settled(pg)
    d_link_bad = await pg.evaluate("[document.querySelector('[data-direct-connect] input')?.value, document.querySelector('[data-connect-status]')?.textContent]")
    await pg.evaluate(f"import('/src/settings/store.ts').then((m) => m.useSettings.setState({{ pendingLink: {good!r} }}))")
    await settled(pg)
    d_link_second = await pg.evaluate("[document.querySelector('[data-direct-connect] input')?.value, document.querySelector('[data-connect-status]')?.textContent]")
    await pg.wait_for_function("() => document.querySelector('[data-direct-connect]') === null")
    ok(
        "D58 a new external pairing link on desktop first launch: the composer swaps to the new link and shows “Connecting” again, connecting into the sessions module",
        d_link_bad == [bad, "无效的配对链接"] and d_link_second == [good, "正在连接"],
        (d_link_bad, d_link_second),
    )

    # D59 a new pairing link arriving from outside while joining a domain: as D58, the drawer connects by the new link
    await fresh("module=devices")
    await pg.evaluate("import('/src/devices/store.ts').then((m) => m.openJoinDomain())")
    await settled(pg)
    await pg.evaluate(f"import('/src/settings/store.ts').then((m) => m.useSettings.setState({{ pendingLink: {bad!r} }}))")
    await settled(pg)
    d_add_bad = await pg.evaluate("[document.querySelector('[data-direct-connect] input')?.value, document.querySelector('[data-connect-status]')?.textContent]")
    await pg.evaluate(f"import('/src/settings/store.ts').then((m) => m.useSettings.setState({{ pendingLink: {good!r} }}))")
    await settled(pg)
    d_add_second = await pg.evaluate("[document.querySelector('[data-direct-connect] input')?.value, document.querySelector('[data-connect-status]')?.textContent]")
    await pg.wait_for_function("() => document.querySelector('[data-direct-connect]') === null")
    d_add_home = await pg.evaluate(f"{st}.drawer === null && {st}.module === 'devices'")
    ok(
        "D59 “Join Domain” on desktop with a new external pairing link: the field swaps to the new link and shows “Connecting” again, and once connected the drawer closes, staying in the devices module",
        d_add_bad == [bad, "无效的配对链接"] and d_add_second == [good, "正在连接"] and d_add_home,
        (d_add_bad, d_add_second, d_add_home),
    )

    # D60 the domain mark and menu (modules §1 “Domains”, 2026-12-09): with two domains or more, the icon rail's top is the current domain's mark (first character, the tooltip the domain name), carrying an amber dot when another domain has sessions needing action;
    #     opened, the menu grows to the right: all domains in join order (small mark, full name, their own dots), the current one checked, “Join Domain” below a separator; no “All”; picking one switches, sending no requests
    DOMAIN_MENU = """(() => {
      const m = document.querySelector('[role=menu]');
      const own = (b) => { const c = b.cloneNode(true); c.querySelectorAll('[aria-hidden="true"], .sr-only').forEach((x) => x.remove()); return c.textContent.trim(); };
      const item = (i) => ({ name: own(i), checked: !!i.querySelector('.lucide-check'), mark: Math.round(i.querySelector('[data-domain-mark]')?.getBoundingClientRect().width ?? 0),
        dot: i.querySelector('.dot')?.dataset.attention ?? null, h: Math.round(i.getBoundingClientRect().height) });
      const trigger = document.querySelector('nav[aria-label="模块"] [aria-haspopup="menu"]').getBoundingClientRect();
      return { left: Math.round(m.getBoundingClientRect().left), from: Math.round(trigger.right), rows: [...m.querySelectorAll('[role=menuitem]')].map(item),
        seps: m.querySelectorAll('[role=separator]').length };
    })()"""
    async def domain_menu():
        await rail_nav().locator("[aria-haspopup='menu']").click()
        await pg.locator('[role="menuitem"]').first.wait_for()
        await still(pg)
        return await pg.evaluate(DOMAIN_MENU)

    async def pick_domain(name):
        await pg.get_by_role("menuitem", name=name).click()
        await pg.wait_for_selector("[role=menu]", state="detached")
        await settled(pg)

    await fresh()
    sent = len(await log())
    mark = (await pg.evaluate(RAIL))["domain"]
    menu = await domain_menu()
    await pick_domain("实验室")
    lab = (await pg.evaluate(f"{st}.domain"), await pg.evaluate(f"{st}.detail.id"), await pg.evaluate(REPOS), (await pg.evaluate(RAIL))["domain"]["text"])
    ok(
        "D60 the domain mark is at the icon rail's top (“工”, tooltip “工坊”, screen reader “Domain, 工坊, Waiting in another domain”, an amber dot); the menu grows to its right: 工坊 (checked), 实验室, marks 20, their own dots, “Join Domain” below a separator, no “All”; picking 实验室 switches: the list holds only 实验室's repositories, opens its most urgent session, the mark becomes “实”, sending no requests",
        mark["text"] == "工" and mark["title"] == "工坊" and mark["label"] == "域，工坊，别的域有待处理" and mark["dot"] == "needs_you"
        and menu["left"] >= menu["from"] and menu["seps"] == 1
        and [(x["name"], x["checked"], x["mark"], x["dot"]) for x in menu["rows"]] == [("工坊", True, 20, "needs_you"), ("实验室", False, 20, "needs_you"), ("加入域", False, 0, None)]
        and lab == ("lab", "s10", LAB_PROJECTS, "实") and len(await log()) == sent,
        (mark, menu, lab, (await log())[sent:]),
    )

    # D61 switching domains (modules §1 “Domains”, “When switching”): each domain remembers its open session, where the list is scrolled, which scheduled task is selected; search folds and clears; the module stays (candidate A); no requests sent
    await fresh()
    await pg.set_viewport_size({"width": 1280, "height": 520})
    await pg.evaluate(f"{st}.openSession('s03')")
    await settled(pg)
    await pg.evaluate("document.getElementById('session-tree').scrollTop = 120")
    await settled(pg)
    sent = len(await log())
    tree_top = "document.getElementById('session-tree').scrollTop"
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    in_view = """(() => { const t = document.getElementById('session-tree').getBoundingClientRect(), r = document.querySelector('#session-tree [data-row-key="s:s10"]')?.getBoundingClientRect();
                 return !!r && r.top >= t.top && r.bottom <= t.bottom; })()"""
    there = await pg.evaluate(f"[{st}.domain, {st}.detail.id, {in_view}]")
    await pg.get_by_role("navigation", name="会话").get_by_role("button", name="搜索").click()
    await pg.keyboard.type("csv")
    await pg.keyboard.press("Control+Meta+Digit1")
    await settled(pg)
    home = await pg.evaluate(f"[{st}.domain, {st}.detail.id, {tree_top}, {st}.searchOpen, {st}.query]")
    await pg.evaluate(f"{st}.setArchiveOpen(true)")
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    lab_archive = await pg.evaluate(f"{st}.archiveOpen")
    await pg.keyboard.press("Control+Meta+Digit1")
    await settled(pg)
    studio_archive = await pg.evaluate(f"{st}.archiveOpen")
    await rail_nav().get_by_role("button", name="定时任务").click()
    await settled(pg)
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    tasks_side = pg.get_by_role("navigation", name="定时任务")
    lab_tasks = (await pg.evaluate(f"{st}.module"), [x.split("\n")[0] for x in await tasks_side.locator("li button").all_inner_texts()])
    await tasks_side.get_by_role("button", name="夜间基准测试").click()
    await settled(pg)
    await pg.keyboard.press("Control+Meta+Digit1")
    await settled(pg)
    studio_tasks = (await tasks_side.locator("li button").count(), await pg.locator("main h1").first.inner_text())
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    lab_again = await pg.locator("main h1").first.inner_text()
    ok(
        "D61 with 工坊 showing s03 and the list scrolled to 120, ⌃⌘2 to 实验室: opens its most urgent s10, the list stopping at the first place that reveals it; having typed in search, ⌃⌘1 back to 工坊: still s03, the list still at 120, search folded and cleared; 工坊 expanded its archive, 实验室 still folded; switching domains in scheduled tasks keeps the module, 实验室 listing only its two tasks; having picked “夜间基准测试”, back in 工坊 it's 工坊's 4 with “依赖巡检” selected, and back in 实验室 “夜间基准测试” is still selected; no requests sent all along",
        there == ["lab", "s10", True] and home == ["studio", "s03", 120, False, ""]
        and not lab_archive and studio_archive and lab_tasks == ("tasks", ["升级构建工具链", "夜间基准测试"]) and studio_tasks == (4, "依赖巡检") and lab_again == "夜间基准测试" and len(await log()) == sent,
        (there, home, lab_archive, studio_archive, lab_tasks, studio_tasks, lab_again, (await log())[sent:]),
    )

    # D63 only one domain: no domain mark, ⌃⌘ does nothing; the account page's group writes no domain name
    await fresh("domains=1")
    single = (await pg.evaluate(RAIL))["domain"]
    await pg.keyboard.press("Control+Meta+Digit1")
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    one_domain = await pg.evaluate(f"[{st}.domain, {st}.detail.id]")
    await rail_nav().get_by_role("button", name="设置").click()
    await settled(pg)
    one_titles = await pg.evaluate("document.querySelectorAll('main section h2').length")
    ok(
        "D63 single domain: no domain mark on the icon rail; ⌃⌘1 and ⌃⌘2 do nothing; the account page writes no domain name",
        single is None and one_domain == ["studio", "s15"] and one_titles == 0,
        (single, one_domain, one_titles),
    )

    # D64 the worst sample's 9 domains: the menu has nine rows plus “Join Domain”, long names wrap without truncating, unusable domains get a hollow dot; ⌃⌘5 goes to the unusable NAS (mark faded), ⌃⌘9 to the ninth
    await fresh("data=worst")
    worst_menu = await domain_menu()
    await pg.keyboard.press("Escape")
    await pg.wait_for_selector("[role=menu]", state="detached")
    await pg.keyboard.press("Control+Meta+Digit5")
    await settled(pg)
    nas = (await pg.evaluate(f"{st}.domain"), (await pg.evaluate(RAIL))["domain"]["faded"])
    await pg.keyboard.press("Control+Meta+Digit9")
    await settled(pg)
    ninth = (await pg.evaluate(f"{st}.domain"), (await pg.evaluate(RAIL))["domain"]["faded"])
    rows = worst_menu["rows"]
    short = min(x["h"] for x in rows)
    ok(
        "D64 nine domains: nine menu rows (full names, no truncation, long ones wrapping to two or more lines) plus “Join Domain”; the unusable NAS, cloud and Raspberry Pi get hollow dots; ⌃⌘5 goes to the NAS, the mark faded; ⌃⌘9 goes to the edge node",
        len(rows) == 10 and rows[-1]["name"] == "加入域" and rows[1]["name"] == "远程构建与基准测试集群实验室" and rows[5]["name"].endswith("（只在发版前一周打开）")
        and rows[5]["h"] > short and [x["name"] for x in rows if x["dot"] == "offline"] == ["NAS", rows[5]["name"], "树莓派"]
        and nas == ("nas", True) and ninth == ("edge", False),
        (rows, nas, ninth),
    )

    # D65 avatar (components §16, 2026-12-10): the icon rail's bottom is your avatar in the current domain, clicking it opens settings' “Account”; changing the name sends one profile/update,
    #     the avatar changing its letter; changing the photo and removing it each send once; switching to another domain swaps the avatar and the account page to that domain's
    await fresh()
    await rail_nav().get_by_role("button", name="设置").click()
    await settled(pg)
    page = await pg.evaluate(
        """(() => ({ group: window.coveDebug.state().settingsGroup, title: document.querySelector('main header h1, main h1')?.textContent.trim(),
             big: Math.round(document.querySelector('main [data-avatar="avatar-lg"]')?.getBoundingClientRect().width ?? 0),
             section: document.querySelector('main section h2')?.textContent.trim() ?? null }))()"""
    )
    sent = len(await log())
    await pg.locator("main").get_by_role("button", name="mira").click()
    field = pg.locator("main").get_by_role("textbox", name="名字")
    await field.fill("米拉")
    await field.press("Enter")
    await settled(pg)
    renamed = ((await log())[sent:], (await pg.evaluate(RAIL))["items"][3]["avatar"])
    await pg.locator("main").get_by_role("button", name="头像").click()
    await pg.locator('[role="menuitem"]').first.wait_for()
    no_photo_menu = await pg.locator('[role="menuitem"]').all_inner_texts()
    await pg.keyboard.press("Escape")
    await pg.wait_for_selector("[role=menu]", state="detached")
    sent = len(await log())
    await pg.locator("main input[type=file]").set_input_files({"name": "me.png", "mimeType": "image/png", "buffer": PNG})
    await pg.wait_for_selector('nav[aria-label="模块"] img[data-avatar]')
    chose = (await log())[sent:]
    await pg.locator("main").get_by_role("button", name="米拉").click()
    await field.fill("unfinished")
    await pg.keyboard.press("Control+Meta+Digit2")
    await settled(pg)
    lab_side = (await pg.evaluate(f"{st}.module"), await pg.locator("main").get_by_role("button", name="mchen").count(), await pg.evaluate("document.querySelector('main section h2')?.textContent.trim()"),
                await pg.evaluate("document.querySelector('nav[aria-label=\"模块\"] [data-avatar]').tagName"))
    await pg.locator("main").get_by_role("button", name="头像").click()
    await pg.get_by_role("menuitem", name="移除图片").click()
    await settled(pg)
    removed = ((await log())[sent + len(chose):], (await pg.evaluate(RAIL))["items"][3]["avatar"])
    ok(
        "D65 clicking the avatar opens settings' “Account” (big avatar 64, the name row writing “mira”, the group writing the domain name “工坊”); renaming to 米拉 sends one profile/update (studio, 米拉), the icon rail's avatar becoming 米; without a photo the avatar menu has only “Choose Photo…”; choosing one sends once (photo set), the icon rail showing the image; ⌃⌘2 to 实验室: still on the account page, the name mchen, the group “实验室”, the avatar the image; removing the photo sends once (photo removed), the avatar back to M",
        page == {"group": "account", "title": "账号", "big": 64, "section": "工坊"}
        and renamed == ([{"action": "profile", "domain": "studio", "name": "米拉"}], "米") and no_photo_menu == ["选择图片…"]
        and chose == [{"action": "profile", "domain": "studio", "photo": "set"}]
        and lab_side == ("settings", 1, "实验室", "IMG") and await field.count() == 0
        and removed == ([{"action": "profile", "domain": "lab", "photo": "removed"}], "M"),
        (page, renamed, no_photo_menu, chose, lab_side, removed),
    )

    # D76 between agents (components §6 creation, mail, flows §10): in s04's second turn, below “Run cove create …” one row “↳ 创建 部署预览环境 · Antigravity · Mac mini”;
    # clicking the name enters s15 (the sidebar selection follows, the collapsed branch expands itself, one open logged), s15's first item being s04's mail “↳ 导出 CSV 的分页 10:06” + indented body (chat, prose);
    # ⌘[ returns to s04, that row still at its original height; clicking the name in the mail returns too; after switching sessions from the sidebar ⌘[ no longer returns
    await fresh()
    view_top = """(sel) => { const r = document.querySelector(sel); const v = document.querySelector('[data-scroll=conversation]');
      return r && v ? Math.round(r.getBoundingClientRect().top - v.getBoundingClientRect().top) : null; }"""
    created_sel = "main [data-created='s15']"
    letter_body = """(() => { const e = document.querySelector('main [data-letter] > .text-prose'); if (!e) return null;
      const probe = document.createElement('i'); probe.style.color = 'var(--color-prose)'; document.body.append(probe);
      const prose = getComputedStyle(probe).color; probe.remove(); const cs = getComputedStyle(e);
      return { text: e.textContent, size: cs.fontSize, prose: cs.color === prose, indented: parseFloat(cs.borderLeftWidth) > 0 }; })()"""
    tool_rows = went = row_shown = opened_once = head = body = top = back = by_letter = after_list = walked = None
    try:
        await pg.evaluate(f"{st}.setExpanded('mini/harbor/main', false)")
        await pg.evaluate(f"{st}.openSession('s04')")
        await settled(pg)
        await pg.evaluate("[...document.querySelectorAll('main button[aria-expanded=false]')].filter((b) => b.textContent.includes('用时')).forEach((b) => b.click())")
        await settled(pg)
        await open_groups(pg)
        await pg.evaluate("document.querySelector(\"main [data-created='s15']\")?.scrollIntoView({ block: 'center' })")
        await still(pg)
        top = await pg.evaluate(view_top, created_sel)
        tool_rows = await pg.evaluate(
            "[...document.querySelectorAll('main [data-step], main [data-created]')].map((e) => e.textContent.trim().replace(/\\s+/g, ' '))"
            ".filter((t) => t.includes('cove create') || t.startsWith('创建'))"
        )
        opens = len(await log("open"))
        await pg.click(f"{created_sel} [data-peer]", timeout=3000)
        await still(pg)
        went = await pg.evaluate(f"[{st}.detail.id, {st}.cursor]")
        row_shown = await pg.locator("#session-tree [data-row-key='s:s15'][aria-selected=true]").count()
        opened_once = [x.get("session") for x in (await log("open"))[opens:]]
        head = (await pg.locator("main [data-letter] > div").first.inner_text(timeout=3000)).split("\n")
        body = await pg.evaluate(letter_body)
        await pg.keyboard.press("Meta+BracketLeft")
        await still(pg)
        back = (await pg.evaluate(f"[{st}.detail.id, {st}.cursor]"), await pg.evaluate(view_top, created_sel))
        await pg.click(f"{created_sel} [data-peer]", timeout=3000)
        await still(pg)
        await pg.click("main [data-letter] [data-peer]", timeout=3000)
        await still(pg)
        by_letter = (await pg.evaluate(f"{st}.detail.id"), await pg.evaluate(view_top, created_sel), await pg.evaluate(f"{st}.trail.length"))
        await pg.click(f"{created_sel} [data-peer]", timeout=3000)
        await still(pg)
        await pg.evaluate(f"{st}.openSession('s01')")
        await settled(pg)
        await pg.keyboard.press("Meta+BracketLeft")
        await still(pg)
        after_list = await pg.evaluate(f"{st}.detail.id")
    except Exception as err:  # a row or a name is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    ok(
        "D76 between agents: in s04 below “Run cove create …” one row “创建 部署预览环境 · Antigravity · Mac mini”; clicking the name enters s15 (sidebar selection, branch expanded, one open logged),"
        "its first item the mail “↳ 导出 CSV 的分页 10:06” + indented body (chat 15, prose); ⌘[ returns to s04's original reading position; clicking the name in the mail returns too; after switching sessions from the sidebar ⌘[ no longer returns",
        walked is None
        and tool_rows is not None and len(tool_rows) == 2 and "cove create" in tool_rows[0] and tool_rows[1] == "创建 部署预览环境 · Antigravity · Mac mini"
        and went == ["s15", "s:s15"] and row_shown == 1 and opened_once == ["s15"]
        and head == ["导出 CSV 的分页", "10:06"]
        and body == {"text": "把 main 部署到预览环境，给评审试试导出。", "size": "15px", "prose": True, "indented": True}
        and top is not None and back[0] == ["s04", "s:s04"] and back[1] is not None and abs(back[1] - top) <= 1
        and by_letter[0] == "s04" and by_letter[1] is not None and abs(by_letter[1] - top) <= 1 and by_letter[2] == 0
        and after_list == "s01",
        walked or (tool_rows, went, row_shown, opened_once, head, body, top, back, by_letter, after_list),
    )

    # D77 in the single column, clicking the creation row into s15 then pressing ⌘F (flows §10): switches to the list, focus into the search field; s15 still open, the history entry still there, not following it back to s04
    await fresh()
    await pg.set_viewport_size({"width": 680, "height": 800})
    await settled(pg)
    searched = walked = None
    try:
        await pg.evaluate(f"{st}.openSession('s04')")
        await settled(pg)
        await pg.evaluate("[...document.querySelectorAll('main button[aria-expanded=false]')].filter((b) => b.textContent.includes('用时')).forEach((b) => b.click())")
        await settled(pg)
        await pg.evaluate("document.querySelector(\"main [data-created='s15']\")?.scrollIntoView({ block: 'center' })")
        await still(pg)
        await pg.click("main [data-created='s15'] [data-peer]", timeout=3000)
        await still(pg)
        await pg.keyboard.press("Meta+KeyF")
        await still(pg)
        searched = await pg.evaluate(f"[{st}.page, document.activeElement?.id ?? null, {st}.detail.id, {st}.trail.length]")
    except Exception as err:  # the row is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    await pg.set_viewport_size({"width": 1280, "height": 800})
    await settled(pg)
    ok(
        "D77 single column: pressing ⌘F after entering s15 from the creation row switches to the list with focus in the search field; s15 still open, the history entry still there",
        walked is None and searched == ["list", "search-input", "s15", 1],
        walked or searched,
    )

    # D99 The send button stays concentric with the lower-right corner as the composer grows.
    await fresh()
    await pg.evaluate(f"{st}.newSession(null)")
    bounds = """() => {
      const box = document.querySelector('main .composer-block');
      const send = box.querySelector('[aria-label="发送"]').getBoundingClientRect();
      const rect = box.getBoundingClientRect();
      const inset = rect.bottom - send.bottom;
      const radius = parseFloat(getComputedStyle(box).borderBottomRightRadius);
      return {height: rect.height, inset, concentric: inset === rect.right - send.right && inset + send.width / 2 === radius && inset + send.height / 2 === radius};
    }"""
    await settled(pg)
    short = await pg.evaluate(bounds)
    await pg.locator("main textarea").fill("第一行\n第二行\n第三行")
    await settled(pg)
    long = await pg.evaluate(bounds)
    ok(
        "D99 the new session composer's option row sits at the bottom, moving down together as lines are typed",
        short["concentric"] and long["concentric"] and short["inset"] == long["inset"] > 0 and long["height"] > short["height"],
        (short, long),
    )

    # D100 two thinking steps within one turn, one with a summary, one with only a duration.
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await pg.locator("main [data-turn='1']").get_by_role("button", name=re.compile("用时")).click()
    await settled(pg)
    await open_groups(pg)
    summary = pg.locator("main [data-think]").first
    await summary.click()
    thought = await pg.locator("main [data-think]").evaluate_all("""els => els.map(e => [
        e.textContent.trim(), e.getAttribute('aria-expanded'), !!e.querySelector('svg'), e.tabIndex
    ])""")
    ok("D100 thinking with a summary expands, empty thinking writes only the duration with no arrow or button",
       len(thought) == 2 and thought[0][1:] == ["true", True, 0]
       and thought[1] == ["已思考 1.2 秒", None, False, -1]
       and await pg.locator("main .thinking").count() == 1, thought)

    # D101 a mail's pictures sit between its header and body, its files after the body, all at the body's indent; a
    # picture previews on click, a file's name opens its page beside the conversation (files.md §8).
    await fresh("theme=light")
    await pg.evaluate(f"{st}.openSession('s15')")
    letter = pg.locator("main [data-letter]")
    layout = await letter.evaluate("""e => {
      const thumb = e.querySelector('img')?.getBoundingClientRect();
      const body = e.querySelector('.text-prose');
      const rows = e.querySelector('[data-attachment-rows]')?.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(body);
      const start = text.getBoundingClientRect();
      return !!thumb && !!rows && e.firstElementChild.getBoundingClientRect().bottom < thumb.top &&
        thumb.bottom < start.top && start.bottom < rows.top && Math.abs(thumb.left - start.left) < 1 && Math.abs(rows.left - start.left) < 1;
    }""")
    samples = []
    if layout:
        await letter.get_by_role("button", name="预览 preview.png").click()
        await still(pg)
        samples.append(await pg.get_by_role("dialog").inner_text())
        await pg.keyboard.press("Escape")
        await still(pg)
        await letter.locator('[data-attachment="deploy.csv"] button[title="deploy.csv"]').click()
        await still(pg)
        samples.append(await pg.locator("[data-attachment-page]").inner_text())
    ok("D101 a mail's pictures sit above its body and its files after it, at the body's indent; a picture previews, a file opens its page",
       layout and samples[0].strip() == "preview.png" and "deploy.csv" in samples[1] and "preview" in samples[1] and "ready" in samples[1], (layout, samples))

    # D102 scrolling a long conversation up, an earlier page loads before reaching the top; after loading the turn just viewed stays in place.
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    box = pg.locator(".bottom-area textarea")
    for n in range(22):
        await box.fill(f"历史 {n}")
        await box.press("Enter")
        await pg.evaluate("window.coveDebug.simulate('s04', 'stopped')")
    await pg.evaluate(f"{st}.openSession('s01')")
    await settled(pg)
    await pg.evaluate(f"{st}.openSession('s04')")
    await still(pg)
    viewport = pg.locator('[data-scroll="conversation"]')
    before = await viewport.evaluate("""v => {
      const count = v.querySelectorAll('[data-turn]').length;
      v.scrollTop = v.clientHeight - 1;
      return [count, v.querySelector('[data-turn="6"]').getBoundingClientRect().top];
    }""")
    await pg.wait_for_function("document.querySelectorAll('main [data-turn]').length === 24")
    await still(pg)
    after = await viewport.evaluate("""v => [v.querySelector('[data-turn="6"]').getBoundingClientRect().top,
        !!v.querySelector('[data-history-loading]'), v.textContent.includes('加载更早的消息')]""")
    ok("D102 an earlier page loads about one screen before the top, existing turns don't move, no button or placeholder left behind",
       before[0] == 20 and abs(before[1] - after[0]) <= 1 and after[1:] == [False, False]
       and len(await log("send")) == 22, (before, after))

    # The saved message is outside the tail on the next visit. The same row must be at the same offset.
    await viewport.evaluate("v => v.scrollTop = 80")
    await settled(pg)
    visible = """v => {
      const top = document.querySelector('main header').getBoundingClientRect().bottom;
      const row = [...v.querySelectorAll('[data-turn]')].find(r => r.getBoundingClientRect().bottom > top);
      return [row.dataset.turn, row.getBoundingClientRect().top - top];
    }"""
    paged = await viewport.evaluate(visible)
    await pg.locator("[data-row-key='s:s05']").click()
    await settled(pg)
    await pg.locator("[data-row-key='s:s04']").click()
    await settled(pg)
    reopened = await viewport.evaluate(visible)
    ok("D102 reopening a long conversation recovers messages beyond the latest page and the offset", int(paged[0]) < 4 and reopened == paged, (paged, reopened))

    # D104 an undelivered message writes its own reason. Later ones first queue, then send in the original order after a successful resend.
    await fresh()
    await pg.evaluate(f"{st}.openSession('s12')")
    await settled(pg)
    failure = pg.locator("main [data-send-failure]").last
    await failure.get_by_text("详情").click()
    code = await pg.locator("main [data-error-detail] code").inner_text()
    await pg.locator(".bottom-area textarea").fill("接下来再做")
    await pg.locator(".bottom-area textarea").press("Enter")
    await settled(pg)
    queued = await pg.locator(".bottom-area li").all_inner_texts()
    ok("D104 a later message shows only as one queued row, the reason and Details under the original bubble", code == "delivery_timeout" and queued == ["接下来再做"] and not await log("send"), (code, queued))
    await failure.get_by_text("重发").click()
    await still(pg)
    first = [len(await log("resend")), len(await log("send")), await failure.count()]
    await pg.evaluate("window.coveDebug.simulate('s12', 'stopped')")
    await settled(pg)
    second = [len(await log("send")), await pg.locator(".bottom-area li").count()]
    ok("D104 one resend waits for the turn to end, then the next one sends once", first == [1, 1, 0] and second == [2, 0], (first, second))

    await fresh("interrupt=hold")
    await pg.evaluate(f"{st}.openSession('s08')")
    await pg.locator(".bottom-area textarea").fill("中断后再发")
    await pg.locator(".bottom-area textarea").press("Enter")
    await pg.get_by_role("button", name="中断", exact=True).click()
    await pg.evaluate("window.coveDebug.settleInterrupt('s08','interrupted')")
    await settled(pg)
    resume = pg.locator(".bottom-area li").get_by_text("发送", exact=True)
    paused = [len(await log("send")), await resume.count()]
    if paused[1]:
        await resume.click()
    ok("D104 after an interrupt the queue head keeps “Send”, clicking it sends on", paused == [0, 1] and len(await log("send")) == 1, paused)

    await fresh()
    await pg.evaluate(f"{st}.openSession('s12')")
    await settled(pg)
    await pg.locator(".bottom-area textarea").fill("等我决定")
    await pg.locator(".bottom-area textarea").press("Enter")
    await pg.locator("main [data-unsent]").last.hover()
    await pg.locator("main [data-unsent]").last.get_by_role("button", name="删除", exact=True).click()
    await settled(pg)
    resume = pg.locator(".bottom-area li").get_by_text("发送", exact=True)
    held = [len(await log("send")), await resume.count(), await pg.locator("main [data-send-failure]").count()]
    if held[1]:
        await resume.click()
    ok("D104 deleting a failed message doesn't send the next one; clicking the queue head's “Send” does", held == [0, 1, 0] and len(await log("send")) == 1, held)

    # D105 the first message shows without waiting for the session's content to load.
    await fresh("slow=1")
    await pg.evaluate(f"{st}.newSession(null)")
    await pg.locator("main textarea").fill("核对这次的发布说明")
    await pg.locator("main textarea").press("Enter")
    await settled(pg)
    first_texts = await pg.locator("main [data-turn] .text-chat").all_inner_texts()
    ok("D105 a new session on a slow connection shows the first message directly", first_texts.count("核对这次的发布说明") == 1 and "正在发送" not in await pg.locator("main").inner_text(), first_texts)

    viewport = pg.locator('[data-scroll="conversation"]')
    await viewport.evaluate("""v => {
      const output = document.createElement('p');
      output.textContent = '一段很长的首条回复。'.repeat(500);
      v.querySelector('[data-turn]').append(output);
    }""")
    await settled(pg)
    followed = await viewport.evaluate("""v => [v.scrollTop, v.scrollHeight - v.clientHeight - v.scrollTop,
        !!document.querySelector('[data-jump] [data-fresh]')]""")
    ok("D105 a new session's first reply longer than a screen follows to the bottom", followed[0] > 0 and abs(followed[1]) <= 1 and not followed[2], followed)

    # D106 the terminal confirmation card. Focus follows the native selection, Esc doesn't answer, writing to config takes one extra confirmation, queueing still works while waiting.
    await fresh("dialog=s03")
    await pg.evaluate(f"window.coveDebug.simulate('s03','asking'); {st}.openSession('s03')")
    await settled(pg)
    dialog = pg.locator(".bottom-area .ask-card")
    focused = "() => document.activeElement.innerText"
    opened = [await pg.evaluate(focused), await dialog.inner_text()]
    await pg.keyboard.press("Escape")
    escaped = await pg.evaluate("document.activeElement.matches('[data-scroll=conversation]')")
    await pg.locator(".bottom-area textarea").fill("保留后面的消息")
    await pg.locator(".bottom-area textarea").press("Enter")
    await settled(pg)
    ok("D106 the native title, description and focus on the second item, Esc returns to the body only, sending from the composer queues", "Review hooks" in opened[0] and "Hooks need review" in opened[1] and "12 hooks" in opened[1] and escaped and not await log("answer") and len(await log("queue")) == 1, (opened, escaped))
    await dialog.locator("[data-choice]").first.focus()
    await pg.keyboard.press("1")
    await settled(pg)
    cancel = await pg.evaluate(focused)
    await pg.keyboard.press("Enter")
    await settled(pg)
    untouched = not await log("answer")
    await dialog.locator("[data-choice]").first.click()
    await dialog.get_by_role("button", name="确认", exact=True).click()
    await settled(pg)
    result = await log("answer")
    ok("D106 writing to config focuses Cancel first, explicit Confirm answers once and leaves a receipt", cancel == "取消" and untouched and len(result) == 1 and "已选择「Trust all and continue」" in await pg.locator("main").inner_text(), (cancel, untouched, result))

    # D107 process messages sit between thinking and tool rows, Markdown kept. The continued original is drawn as usual with the answer.
    await fresh("flow=s06")
    await pg.evaluate(f"{st}.openSession('s06')")
    await settled(pg)
    progress = pg.locator("main [data-commentary]")
    text = await pg.locator("main").inner_text()
    collapsed = await progress.count() == 0 and "已更新" in text and "No response requested." in text
    await pg.locator("main [data-turn='0']").get_by_role("button", name=re.compile("用时")).click()
    await settled(pg)
    order = await progress.evaluate("""e => [e.previousElementSibling.textContent, e.querySelector('strong')?.textContent, e.nextElementSibling.textContent]""")
    ok("D107 process messages fold with “Worked for”, expanding keeps Markdown and the original order, the original reply still visible", collapsed and "思考" in order[0] and order[1] == "14 条命令" and "读取" in order[2], (collapsed, order))

    # D109 an unrecognized startup screen folds the draft and stops the working row; “Open terminal” goes through the same face switch.
    await fresh("blocked=s03")
    await pg.evaluate(f"{st}.openSession('s03')")
    await pg.locator(".bottom-area textarea").fill("这是一条草稿")
    await pg.locator("main input[type=file]").set_input_files({"name": "note.txt", "mimeType": "text/plain", "buffer": b"note"})
    await pg.evaluate("window.coveDebug.simulate('s03','asking')")
    await settled(pg)
    strip = await pg.locator(".bottom-area [data-strip]").inner_text()
    hidden = await pg.locator("main [data-working], .bottom-area textarea, .bottom-area .ask-card").count()
    await pg.get_by_role("button", name="打开终端").click()
    await settled(pg)
    terminal = await pg.evaluate(f"{st}.detail.face")
    await pg.evaluate(f"window.coveDebug.simulate('s03','stopped'); {st}.setFace('chat')")
    await settled(pg)
    restored = [await pg.locator(".bottom-area textarea").input_value(), await pg.locator(".bottom-area .relative[title='note.txt']").count()]
    ok("D109 an unknown startup screen writes once, the button switches to the terminal, and after recovering the draft and attachments are still there", "Codex 停在一个画面上" in strip and hidden == 0 and terminal == "terminal" and restored == ["这是一条草稿", 1], (strip, hidden, terminal, restored))

    # D121 a screen answerable only in the terminal keeps the title, description and draft, offering no answerable options.
    await fresh("terminalAnswer=s03")
    await pg.evaluate(f"window.coveDebug.simulate('s03','asking'); {st}.openSession('s03')")
    await settled(pg)
    card = pg.locator(".bottom-area .ask-card")
    switch = card.get_by_role("button", name="打开终端", exact=True)
    preview = await card.all_inner_texts()
    controls = await card.locator("[data-choice], textarea, input").count()
    draft = pg.locator(".bottom-area textarea")
    await draft.fill("把剩下的改动列出来")
    await draft.evaluate("d => d.setSelectionRange(1,4)")
    view = pg.locator('[data-scroll="conversation"]')
    await view.evaluate("v => v.scrollTop = 0")
    await settled(pg)
    start = await view.evaluate("v => v.scrollTop")
    returned = []
    if await switch.count():
        await switch.click()
        # The terminal opens and takes focus only after all font subsets have loaded.
        await appeared(pg, ".terminal-face .xterm:focus-within")
        focus = await pg.evaluate("!!document.activeElement.closest('.terminal-face .xterm')")
        if focus:
            await pg.keyboard.press("2")
        await pg.keyboard.press("Meta+Alt+Digit1")
        await settled(pg)
        returned = [focus, await pg.evaluate(f"{st}.detail.face"), await draft.evaluate("d => [d.value,d.selectionStart,d.selectionEnd]"), await view.evaluate("v => v.scrollTop")]
    ok("D121 answerable only in the terminal it gives only the face switch, pressing 2 in the terminal doesn't answer the card, back in the conversation the draft, selection and reading position are kept",
       len(preview) == 1 and all(word in preview[0] for word in ["确认", "Hooks need review", "12 hooks", "在终端里回答", "打开终端"]) and controls == 0
       and returned == [True, "chat", ["把剩下的改动列出来",1,4], start] and not await log("answer"), (preview, controls, returned))

    # D122 attaching uploads at once. Until it finishes, Return, Send and Queue can't take the draft away; a failure resends from the original block.
    upload_checks = []
    for sid, state in [("s04", "hold"), ("s08", "hold"), ("s04", "fail")]:
        await fresh("upload=" + state)
        await pg.evaluate(f"{st}.openSession('{sid}')")
        await settled(pg)
        box = pg.locator(".bottom-area textarea")
        await box.fill("和附件一起")
        await pg.locator("main input[type=file]").set_input_files({"name": "log.txt", "mimeType": "text/plain", "buffer": b"test"})
        await settled(pg)
        file = pg.locator(".bottom-area .relative[title='log.txt']")
        sending = pg.locator(".bottom-area").get_by_role("button", name="排队" if sid == "s08" else "发送", exact=True)
        locked = await sending.count() == 1 and await sending.is_disabled()
        progress = await file.locator("[role=progressbar]").count()
        await box.press("Enter")
        await settled(pg)
        kept = not await log("send") and not await log("queue") and await box.input_value() == "和附件一起"
        retried = False
        if state == "fail":
            retry = file.get_by_role("button", name="重试上传 log.txt", exact=True)
            if await retry.count():
                await retry.click()
                await settled(pg)
                await box.press("Enter")
                await settled(pg)
                retried = [a["session"] for a in await log("send")] == [sid] and await pg.locator("main [data-turn] [data-attachment-rows] [data-attachment='log.txt'][data-as=file]").count() == 1
        upload_checks.append([locked, kept, progress, retried])
    ok("D122 uploading locks Send, Return and Queue, a failure resends from the original block, and success sends only once",
       upload_checks == [[True,True,1,False], [True,True,1,False], [True,True,0,True]], upload_checks)

    # D123 oversized images and files state their reason too; sending the rest still stays in this session.
    await fresh()
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    await pg.evaluate(OVERSIZE_FILES)
    await settled(pg)
    area = pg.locator(".bottom-area")
    marked = area.get_by_text("文件过大", exact=True)
    before = [await marked.count(), await area.get_by_role("button", name="发送", exact=True).is_disabled()]
    await area.locator("textarea").fill("只发文字")
    await area.locator("textarea").press("Enter")
    await settled(pg)
    after = [await marked.count(), [a["session"] for a in await log("send")], await pg.locator("main [data-turn] :is([data-attachment='photo.png'],[data-attachment='logs.zip'])").count()]
    ok("D123 oversized images and files are both marked “Too large”, text can be sent alone, the oversized blocks stay in the draft", before == [2,True] and after == [2,["s04"],0], (before, after))

    # D124 entering a long conversation from the loading placeholder. Sending a question checks the real bubble position; while reading old messages, outside output and queueing mustn't move the person.
    await fresh("slow=1&theme=light")
    await pg.set_viewport_size({"width": 1280, "height": 820})
    await pg.locator("[data-row-key='s:s04']").click()
    await settled(pg)
    viewport = pg.locator('[data-scroll="conversation"]')
    box = pg.locator(".bottom-area textarea")
    loading = await viewport.locator("[data-turn]").count() == 0
    for n in range(8):
        await box.fill(f"第 {n + 1} 个问题")
        await box.press("Enter")
        await pg.evaluate("window.coveDebug.simulate('s04', 'stopped')")
    await settled(pg)
    await viewport.evaluate("v => v.scrollTop = v.scrollHeight")
    await settled(pg)
    bottom = await viewport.evaluate("v => [v.querySelectorAll('[data-turn]').length, v.scrollTop, v.scrollHeight - v.clientHeight]")
    await box.fill("从长会话底部发送")
    await box.press("Enter")
    await settled(pg)
    sent = await viewport.evaluate("""v => {
      const [prev, last] = [...v.querySelectorAll('[data-turn]')].slice(-2);
      const b = last.querySelector('.rounded-bubble');
      const top = document.querySelector('main header').getBoundingClientRect().bottom;
      const prior = prev.getBoundingClientRect().bottom;
      const r = b.getBoundingClientRect();
      const bottom = v.getBoundingClientRect().bottom - parseFloat(getComputedStyle(v).paddingBottom);
      const work = v.querySelector('[data-working]')?.getBoundingClientRect();
      return { text: b.innerText, prior: prior - top, gap: last.getBoundingClientRect().top - prior,
               visible: r.height > 0 && r.top >= top && r.bottom <= bottom && work && work.bottom <= bottom + 1,
               remaining: v.scrollHeight - v.clientHeight - v.scrollTop };
    }""")
    turn_gap = json.loads((ROOT / "design/tokens/tokens.json").read_text())["size"]["desktop"]["turn-gap"]
    ok("D124 pressing Send at the end of a long conversation keeps the previous turn visible, the new bubble joining below with the turn gap, the bubble and the working row fully visible and pinned to the bottom",
       loading and bottom[0] == 10 and bottom[1] == bottom[2] > 500 and sent["text"] == "从长会话底部发送"
       and sent["prior"] > 0 and abs(sent["gap"] - turn_gap) <= 1 and sent.get("visible") and abs(sent["remaining"]) <= 1, (loading, bottom, sent))
    await viewport.evaluate("v => v.scrollTop -= 500")
    await settled(pg)
    watching = await viewport.evaluate("v => v.scrollTop")
    await viewport.evaluate("""v => {
      const reply = document.createElement('p');
      reply.textContent = '收到后续输出。'.repeat(500);
      [...v.querySelectorAll('[data-turn]')].at(-1).append(reply);
    }""")
    await settled(pg)
    await box.fill("等这一轮结束")
    await box.press("Enter")
    await settled(pg)
    while_away = [await viewport.evaluate("v => v.scrollTop"), await pg.locator("[data-jump] [data-fresh]").count(),
                  await pg.locator(".bottom-area li").get_by_text("等这一轮结束", exact=True).count(), len(await log("send")), len(await log("queue"))]
    ok("D124 the body swapped in from the loading page keeps being measured; while reading old messages new output only adds a dot, queueing doesn't jump",
       while_away == [watching, 1, 1, 9, 1], (watching, while_away))

    # D125 switching sessions twice in the sidebar checks the first frame drawing the body, the draft's selection, and the independent follow state (components §6, H4).
    await fresh()
    await pg.set_viewport_size({"width": 1280, "height": 820})
    one = pg.locator("[data-row-key='s:s04']")
    other = pg.locator("[data-row-key='s:s05']")
    await one.click()
    await still(pg)
    box = pg.locator(".bottom-area textarea")
    view = pg.locator('[data-scroll="conversation"]')
    await box.fill("测试这一段选区是否还在")
    await box.evaluate("b => b.setSelectionRange(4, 10, 'backward')")
    await view.evaluate("v => v.scrollTop = v.scrollHeight - v.clientHeight - 500")
    await settled(pg)
    read = """() => {
      const v = document.querySelector('[data-scroll="conversation"]'), d = document.querySelector('.bottom-area textarea');
      return [v.scrollTop, v.scrollHeight - v.clientHeight, d.value, d.selectionStart, d.selectionEnd, d.selectionDirection];
    }"""
    left = await pg.evaluate(read)
    await other.click()
    await settled(pg)
    await box.fill("另一会话")
    await box.evaluate("b => b.setSelectionRange(0, 2)")
    await pg.evaluate("""() => {
      window.firstVisible = null;
      const frame = () => {
        const v = document.querySelector('[data-scroll="conversation"]');
        if (window.coveDebug.state().detail.id === 's04' && v?.querySelector('[data-turn]')?.checkVisibility({visibilityProperty:true})) window.firstVisible = v.scrollTop;
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }""")
    await one.click()
    await settled(pg)
    returned = await pg.evaluate(read)
    first_paint = await pg.evaluate("window.firstVisible")
    ok("D125 switching sessions in the sidebar and returning restores the scrolled-up position and the draft's selection in the first frame",
       0 < left[0] < left[1] and returned == left and first_paint == left[0], (left, returned, first_paint))
    await other.click()
    await settled(pg)
    second = await pg.evaluate(read)
    await view.evaluate("""v => {
      const output = document.createElement('p');
      output.textContent = '另一条回复。'.repeat(400);
      [...v.querySelectorAll('[data-turn]')].at(-1).append(output);
    }""")
    await settled(pg)
    following = await pg.evaluate(read)
    ok("D125 the other session keeps its own selection and follow-to-bottom state", second[2:5] == ["另一会话", 0, 2]
       and following[1] > second[1] and following[0] == following[1], (second, following))

    # D126 the selected and hover fills change the title's composite contrast. The keyboard cursor uses a thin ring instead, not changing the selected fill.
    for theme in ["light", "dark"]:
        await fresh("theme=" + theme)
        row = pg.locator("[data-row-key='s:s04']")
        await pg.mouse.move(650, 50)
        normal = await row.evaluate(quality.ROW_CONTRAST)
        await row.hover()
        hover = await row.evaluate(quality.ROW_CONTRAST)
        await row.click()
        await pg.mouse.move(650, 50)
        await settled(pg)
        chosen = await row.evaluate(quality.ROW_CONTRAST)
        await pg.locator("#session-tree").focus()
        await pg.keyboard.press("ArrowUp")
        await pg.keyboard.press("ArrowDown")
        await settled(pg)
        ring = await row.evaluate("""r => r.matches('[data-cursor]') && getComputedStyle(r).boxShadow !== 'none'""")
        await pg.locator("nav").get_by_role("button", name="归档").click()
        await settled(pg)
        archived = pg.locator("#session-tree [data-row-key^='a:']").first
        await archived.click()
        await pg.mouse.move(650, 50)
        await settled(pg)
        closed = await archived.evaluate(quality.ROW_CONTRAST)
        checks = [normal, hover, chosen, closed]
        ok(f"D126 {theme} session row titles pass in the normal, hover, selected and archive-selected states, keyboard focus keeps the thin ring",
           all(r["title"] >= 4.5 for r in checks) and not normal["selected"] and hover["bg"] != normal["bg"]
           and all(r["selected"] and r["primary"] for r in [chosen, closed]) and ring, (checks, ring))

    # D127 a desktop button darkens its own fill on press, releasing outside doesn't trigger, releasing in place switches.
    for theme in ["light", "dark"]:
        await fresh("theme=" + theme)
        await pg.locator("[data-row-key='s:s04']").click()
        await settled(pg)
        for label in ("终端", "新会话"):
            switch = label == "终端"
            button = pg.get_by_role("radio" if switch else "button", name=label, exact=True).first
            state = f"() => {{const d = {st}.detail; return d.face ?? d.kind}}"
            background = "b => getComputedStyle(b).backgroundColor"
            await pg.mouse.move(680, 120)
            rest = await button.evaluate(background)
            await button.hover()
            hover = await button.evaluate(background)
            await pg.mouse.down()
            pressed = await button.evaluate(background)
            strong = await button.evaluate("""(b, hover) => {
              const alpha = color => Number(color.split(',').at(-1).replace(')', ''));
              return alpha(getComputedStyle(b).backgroundColor) > alpha(hover);
            }""", hover)
            down = await pg.evaluate(state)
            await pg.mouse.move(680, 120)
            outside = await button.evaluate(background)
            await pg.mouse.up()
            await settled(pg)
            cancelled = await pg.evaluate(state)
            await button.hover()
            await pg.mouse.down()
            again = await pg.evaluate(state)
            await pg.mouse.up()
            await pg.mouse.move(680, 120)
            await settled(pg)
            committed = await pg.evaluate(state)
            selected = await button.get_attribute("aria-checked" if switch else "aria-current")
            ok(f"D127 {theme} {label} darkens on press, cancels on moving out, confirms on release, the selected state kept",
               strong and pressed not in [rest, hover] and outside == rest and down == cancelled == again == "chat"
               and committed == ("terminal" if switch else "new") and selected == ("true" if switch else "page"),
               (rest, hover, pressed, outside, down, cancelled, again, committed, selected))
            if switch:
                await pg.get_by_role("radio", name="对话", exact=True).click()
                await settled(pg)

    ok("D no page errors", not pg.errors, pg.errors)
    await pg.close()


async def check_d66(browser, base):
    st = ST
    # D66 the composer follows Codex (components §7, §11, modules §3 “General”): settings' “General” has no switches and no “Default permission mode”; in a session the composer's bottom left is permissions, the bottom right
    # before sending one “model · effort” pill (the effort written as the agent's raw value in a secondary color), no agent; the model menu lists this agent's models, model first then effort, a model with no effort writing only its name;
    # the new session page has only the device and project pills, above the composer, outside it; the agent sits at the bottom right, left of the model, switching agents swapping the model list; a session created there carries its permissions and model;
    # having picked Haiku in a session, the new session page continues with it.
    pg = await open_desktop(browser, base)
    row = """(() => {
      const model = document.querySelector('main [aria-label="模型"]');
      if (!model) return null;
      const r = model.getBoundingClientRect(), y = r.top + r.height / 2;
      const buttons = [...document.querySelectorAll('main button')].filter((b) => { const q = b.getBoundingClientRect(); return q.width > 0 && Math.abs(q.top + q.height / 2 - y) < 4; })
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
      const quiet = [...model.querySelectorAll('span')].filter((s) => s.children.length === 0 && s.textContent.trim() && getComputedStyle(s).color !== getComputedStyle(s.parentElement).color);
      return { order: buttons.map((b) => b.getAttribute('aria-label')), text: Object.fromEntries(buttons.filter((b) => b.textContent.trim()).map((b) => [b.getAttribute('aria-label'), b.textContent.trim()])),
               quiet: quiet.map((s) => s.textContent.trim()) };
    })()"""
    targets = """(() => {
      const machine = document.querySelector('main [aria-label="设备"]'), box = document.querySelector('main textarea');
      if (!machine || !box) return null;
      const bar = machine.parentElement, block = box.closest('.composer-block');
      return { order: [...bar.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label')), above: bar.getBoundingClientRect().bottom <= block.getBoundingClientRect().top,
               outside: !block.contains(bar) };
    })()"""
    tasks = "window.coveDebug.tasks()"

    async def choose(model: str, effort: str = ""):
        # Menus fade in and out: read and click only once the last one has gone and this one is up.
        await model_menu(pg)
        listed = [x.strip() for x in await pg.get_by_role("menu").get_by_role("menuitem").all_inner_texts()]
        await choose_model(pg, model)
        if effort:
            await choose_model(pg, effort)
        return listed, await pg.evaluate(row)

    # A missing control fails in a few seconds, not the default 30 (this page closes after this check).
    pg.set_default_timeout(5000)
    walked = None
    general = in_session = sonnet = haiku = on_new = codex = created = in_created = task_detail = task_form = None
    try:
        await pg.evaluate(f"{st}.openSettings('general')")
        await settled(pg)
        general = (await pg.locator("main [role=switch]").count(), await pg.locator("main").get_by_role("button", name="默认权限模式").count())
        await pg.evaluate(f"{st}.openSession('s01')")
        await settled(pg)
        in_session = await pg.evaluate(row)
        sonnet = await choose("Sonnet 5.5", "high")
        haiku = await choose("Haiku 5.5")
        await pg.evaluate(f"{st}.newSession(null)")
        await settled(pg)
        on_new = (await pg.evaluate(row), await pg.evaluate(targets))
        await pg.locator('main [aria-label="agent"]').click()
        await pg.get_by_role("menuitem", name="Codex").click()
        await settled(pg)
        initial_model = (await pg.evaluate(row))["text"]["模型"]
        ok("D66 a new session picks the menu's first item and that model's default effort", initial_model == "GPT-6.2 Sol medium", initial_model)
        codex = await choose("GPT-6.2 Sol", "xhigh")
        await pg.locator('main [aria-label="权限"]').click()
        await pg.get_by_role("menuitem", name="Read Only").click()
        await pg.get_by_role("textbox", name="提示词").fill("照 Codex 起一个")
        await pg.keyboard.press("Enter")
        await settled(pg)
        created = (await pg.evaluate(f"{st}.detail")).get("id")
        await pg.evaluate(f"{st}.openSession('{created}')")
        await settled(pg)
        in_created = await pg.evaluate(row)
        await pg.evaluate(f"{st}.setModule('tasks'); {tasks}.select('t1')")
        await settled(pg)
        task_detail = "权限" in await pg.locator("main").inner_text()
        await pg.evaluate(f"{tasks}.newTask()")
        await settled(pg)
        initial = await pg.locator('main [aria-label="agent"]').inner_text()
        task_model = await pg.locator('main [aria-label="模型"]').inner_text()
        calls = await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'create')")
        ok("D66 one creation carries the original name and effort, a new task continuing the same choice",
           initial == "Codex" and task_model == "GPT-6.2 Sol xhigh"
           and [(c.get("machine"), c.get("model"), c.get("effort"), c.get("service")) for c in calls]
           == [("mini", "gpt-6.2-sol", "xhigh", None)], (initial, task_model, calls))
        await pg.evaluate(f"{tasks}.edit('t1')")
        await settled(pg)
        task_form = await pg.locator('main [aria-label="权限"]').count()
        await pg.evaluate(f"{tasks}.closeForm(); {st}.setModule('sessions')")
        await settled(pg)
    except Exception as err:  # a control the layout should have is missing: noted, the check fails instead of hanging
        walked = str(err).splitlines()[0]
    session_row = ["权限", "模型", "发送"]
    ok(
        "D66 the composer follows Codex: settings' “General” has no switches and no “Default permission mode”; s01's bottom left reads “Manual”, the bottom right before sending “Opus 5.5 high” (the agent's default, the effort its raw value in a secondary color), no agent;"
        "the model menu lists Claude's four subscription models first, then the two DeepSeek models registered in 工坊 (grouping see D98), picking Sonnet 5.5 → high yields “Sonnet 5.5 high”, picking Haiku 5.5 writes only the name; the new session page has only device and project, above the composer, outside it,"
        "the agent at the bottom right left of the model, permissions defaulting to “Bypass Permissions”; switching to Codex lists two GPT-6.2 Sol and one DeepSeek, picking xhigh and permissions Read Only, the created session carrying them with no agent; the task details and form carry permissions",
        walked is None
        and general == (0, 0)
        and in_session == {"order": session_row, "text": {"权限": "Manual", "模型": "Opus 5.5 high"}, "quiet": ["high"]}
        and sonnet == (["Opus 5.5", "Fable", "Sonnet 5.5", "Haiku 5.5", "deepseek-flash", "deepseek-v4-pro"], {"order": session_row, "text": {"权限": "Manual", "模型": "Sonnet 5.5 high"}, "quiet": ["high"]})
        and haiku[1]["text"]["模型"] == "Haiku 5.5" and haiku[1]["quiet"] == []
        and on_new[1] == {"order": ["设备", "项目"], "above": True, "outside": True}
        and on_new[0]["order"] == ["权限", "agent", "模型", "发送"]
        and on_new[0]["text"] == {"权限": "Bypass Permissions", "agent": "Claude Code", "模型": "Haiku 5.5"}
        and codex[1]["text"]["权限"] == "Full Access" and codex[0] == ["GPT-6.2 Sol", "GPT-6.2 Sol mini", "deepseek-flash"] and codex[1]["text"]["模型"] == "GPT-6.2 Sol xhigh"
        and in_created is not None and in_created["order"][:2] == ["权限", "模型"] and "agent" not in in_created["order"]
        and in_created["text"]["权限"] == "Read Only" and in_created["text"]["模型"] == "GPT-6.2 Sol xhigh"
        and (task_detail, task_form) == (True, 1),
        walked or (general, in_session, sonnet, haiku, on_new, codex, created, in_created, task_detail, task_form),
    )
    ok("D66 no page errors", not pg.errors, pg.errors)
    await pg.close()


SCREEN_CHECKS = {"D66": check_d66}


# Independently runnable checks. Pass their numbers to design:regress to run just those cases.
CASES = {
    "D153": ("light and dark task row text contrast in normal, hover, selected and paused states", row_contrast.desktop_tasks),
    "D154": ("light and dark file tree name and Git mark contrast, and editor added/removed line number contrast", row_contrast.desktop_files),
    "D189": ("one edit changing three files, the second page filled by bytes, the path truncated in the middle, the keyboard expanding each block in place from 20 lines", diff_expand.desktop),
    **pairing.CASES,
    **app_update.CASES,
    **files.CASES,
    **file_preview.CASES,
    **desktop_background.CASES,
    **desktop_background_states.CASES,
    **desktop_error_place.CASES,
    **desktop_stream_v9.CASES,
    **desktop_process_groups.CASES,
    **desktop_close_wait.CASES,
    "D62": ("clicking a 实验室 session's notification in the 工坊 hub drawer switches to 实验室 and opens s14 only once", notice_domain),
    **desktop_surfaces.CASES,
    "D157a": ("signed out with no provider, the new session page and task form hide models and creation carries no model or effort", task_form.empty_models),
    "D157b": ("picking a provider and effort in the task form keeps the choice when reopening the new session page", task_form.remember_model),
    "D157c": ("re-picking when the provider, model or effort disappears, listing only providers when signed out, and listing subscriptions when the login state is unknown", task_form.stale_model),
    "D157": ("a new task prefers the installed default agent, lists installed agents and the terminal per device with marks, selectable while signed out", task_form.agents),
    "D157e": ("Antigravity's login state matches the task model menu, allowing login while signed out", task_form.agent_login),
    "D157d": ("long model names in a narrow window are fully readable on the new session page and the task form, not pushing out the send button", task_form.desktop_model_size),
    "D159": ("the task form in a narrow window keeps the time zone and the agent's full name", task_form.narrow),
    "D158": ("clones of the same name and branch in scheduled tasks select only one, and saving, editing and running still use the second", task_form.clones),
    "D156": ("the agent picker, session rows and creation receipts in both languages write Antigravity, the command identifier unchanged", agent_name.desktop),
    "D103": ("a sent message joins below the preceding text and follows to the bottom, doesn't move after scrolling up, and the round button returns to the bottom", send.desktop),
    "D155": ("the terminal's cell width and height, padding, frame and in-place recolor at 1× and 2×", desktop_terminal.grid),
    "D179": ("a failed model switch shows only the reason, history read back has no time row, the card height unchanged", desktop_commands.switch_failure),
    "D152": ("an interactive command opens a menu or points to the terminal, a refusal doesn't hold the queue head, the next message sends as usual after a model switch", desktop_commands.interactive),
    "D117": ("searching a long project name and long branch in the narrowest window keeps the query and results inside the window, selectable with the pointer", projects.narrow_search),
    "D3": ("empty checkouts aren't listed, a branch menu has only New Session, and closing the last session collapses the branch but keeps it selectable", desktop_rows.checkouts),
    "D128": ("the three kinds of row share one menu, empty branches hide after archiving, and Remove only affects the selected project", desktop_rows.menus),
    "D129": ("session and scheduled task input, placeholder and bubbles are all 15/25, the config pill 13/18, the question gap 20 and the turn gap 40, hover and focus actions taking no height", desktop_layout.typography),
    "D130": ("cards and the composer get their shadow by focus, form fields are outlined only when focused, spacing 4 and 16", desktop_layout.cards),
    "D137": ("at 400, 360, 680 and 1280 wide the session's body and bottom area align left and right, the conversation doesn't scroll horizontally", desktop_layout.column),
    "D138": ("the rewind and fork preview line leaves the turn gap of 40, the copy button not covering the preview line on hover or keyboard focus", desktop_layout.preview),
    "D131": ("tool calls between process messages fold into closed process groups that open to them in order, failures fold with the turn and carry their dot only on their own row, permission waits sit on their own, the current step written once", desktop_process.process),
    "D132": ("Worked for, tools and thinking expand and collapse without shifting, switching directly with Reduce Motion", desktop_motion.fold),
    "D133": ("the two-width sidebar, menus, dialogs and scrim, and the round back-to-bottom button all enter and leave in their set durations", desktop_motion.panels),
    "D134": ("the bottom card answering elsewhere, appearing, erroring and the two halves of the narrow strip all move; typing and Reduce Motion don't", desktop_motion.bottom),
    "D136": ("a new session or the device going offline during Remove Project confirmation keeps the project with an in-place explanation, expanding details not covering the next row", desktop_rows.refused),
    "D135": ("reopening the sidebar, round button and Worked for mid-collapse keeps the node and reverses from the current value", desktop_motion.reverse),
    "D192": ("every running spinner and reconnect spinner shares one phase across late mounts, branch folding, project menu, filter, virtual scroll, scheduled tasks and Reduce Motion", desktop_motion.spin_sync),
    "D116": ("the project title always shows the collapse arrow on its left, collapsing sends no requests, searching expands", project_tree.desktop_fold),
    "D120": ("projects take part in the tree's keyboard navigation, ← → move between levels, Return toggles expansion, Tab leaves the whole tree", project_tree.desktop_fold_keys),
    "D115": ("back and forward enable and disable with drawers, session jumps, the single column and modules, and do nothing with nowhere to go", navigation.navigation),
    "D114": ("dragging a project picks up only the title, the whole group giving way; across devices, Esc, dragging back and out cancel; after release the project menu order agrees", project_drag.desktop_order),
    "D118": ("dragging to the sidebar's top and bottom edges auto-scrolls, back at the first row the whole group gives way, release moves only once", project_drag.desktop_edges),
    "D119": ("the project's screen-reader Move Up and Move Down each shift one row, disabled at the ends out of bounds", project_tree.desktop_moves),
    "D113": ("the project menu searches as you type, selects with the keyboard, handles Backspace and two Esc, returning to the prompt", projects.desktop_search),
    "D112": ("the imported empty folder notes sits next to same-device projects, can start a session from its title and be searched by name", project_tree.desktop_empty),
    "D111": ("same-name clones on one device split into two groups, the second group's new session and menu pointing at the second project", project_tree.desktop_identity),
    "D110": ("a new worktree's invalid name, duplicate name and branch conflict each report only the first in turn, recovering once corrected", projects.desktop_form),
    "D81": ("after import a plain folder can still be selected, entered and have a sub-repository imported; an imported repository has no arrow and isn't imported twice", project_import.folders),
    "D56": ("first launch and Join Domain show the pairing question, the link placeholder and the hub-creation command always copyable", pairing.desktop),
}


async def main() -> int:
    selected = sys.argv[1:]
    if unknown := set(selected) - CASES.keys() - SCREEN_CHECKS.keys():
        sys.exit(f"cannot run {sorted(unknown)} alone; choose from {list(CASES) + list(SCREEN_CHECKS)}")
    print("Starting desktop regressions...", flush=True)
    with desktop_server() as desktop_url:
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            if not selected:
                await desktop(browser, desktop_url)
                await devices.desktop(browser, desktop_url, ok)
                await models.desktop(browser, desktop_url, ok)
                await quality.desktop(browser, desktop_url, ok)
            for number in selected or [*SCREEN_CHECKS, *CASES]:
                if number in SCREEN_CHECKS:
                    await SCREEN_CHECKS[number](browser, desktop_url)
                    continue
                title, check = CASES[number]
                name = f"{number} {title}"
                try:
                    await check(browser, desktop_url)
                except Exception:
                    ok(name, False, traceback.format_exc())
                else:
                    ok(name, True)
            await browser.close()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
