"""The session list across every joined domain (components §1): levels, folds, pins, and the order this client keeps."""

import json

from harness import ROOT, ST, freeze_clock, open_desktop, still

HINT_MS = json.loads((ROOT / "design/tokens/tokens.json").read_text())["delay"]["hint"]

FAST = f"{json.loads((ROOT / 'design/tokens/tokens.json').read_text())['duration']['fast'] / 1000:g}s"
STORE = "cove.navigation.v1"
# Tall enough for every row of the sample to be drawn (the list is virtual).
TALL = 1500
KEYS = "[...document.querySelectorAll('#session-tree [data-row-key]')].map((e) => e.dataset.rowKey)"
LIFTED = "[...document.querySelectorAll('#session-tree [data-lift]')].map((e) => [e.querySelector('[data-row-key]').dataset.rowKey, e.dataset.lift])"
REQUESTS = "window.coveDebug.log().length"
# Every slide that starts in the list, its row and duration: the siblings' transitions while a block is lifted, and
# the settling animations after a drop, a cancel or a step.
SLIDES = """() => {
    window.slides = [];
    const key = (el) => el.querySelector('[data-row-key]')?.dataset.rowKey;
    document.addEventListener('transitionrun', (e) => {
        if (e.propertyName !== 'transform' || !e.target.closest('#session-tree')) return;
        window.slides.push([key(e.target), getComputedStyle(e.target).transitionDuration]);
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
        if (this.closest('#session-tree')) window.slides.push([key(this), `${options.duration / 1000}s`, 'settle']);
        return animate.call(this, frames, options);
    };
}"""


def row(pg, key):
    return pg.locator(f"#session-tree [data-row-key='{key}']")


async def tops(pg, keys):
    return [round((await row(pg, k).bounding_box())["y"]) for k in keys]


async def saved(pg):
    return await pg.evaluate(f"JSON.parse(localStorage.getItem('{STORE}') ?? 'null')")


async def keys(pg, prefix=""):
    return [k for k in await pg.evaluate(KEYS) if k.startswith(prefix)]


async def lift(pg, key):
    """Press on a row and travel past the threshold: its block comes up. Returns the pointer."""
    box = await row(pg, key).bounding_box()
    x, y = box["x"] + 70, box["y"] + box["height"] / 2
    await pg.mouse.move(x, y)
    await pg.mouse.down()
    await pg.mouse.move(x, y + 3)
    assert not await pg.locator("#session-tree [data-lift]").count(), "lifted under the threshold"
    await pg.mouse.move(x, y + 6)
    await pg.locator("#session-tree [data-lift]").first.wait_for()
    return x, y


async def over(pg, x, key):
    """Bring the lifted block over a sibling's row (just past its top edge)."""
    await pg.mouse.move(x, (await row(pg, key).bounding_box())["y"] + 10, steps=6)
    await still(pg)


async def drop(pg):
    await pg.mouse.up()
    await pg.locator("#session-tree [data-lift]").first.wait_for(state="detached")
    await still(pg)


async def tall(browser, base, query=""):
    pg = await open_desktop(browser, base, query, height=TALL)
    pg.set_default_timeout(4000)
    await still(pg)
    return pg


async def outline(browser, base):
    """D33: the levels and their look; D36: the marks each level carries."""
    pg = await tall(browser, base, "theme=light")
    assert await keys(pg) == [
        "d:studio", "n:mini", "g:mini/harbor", "s:s02", "s:s03", "s:s15",
        "b:mini/harbor/feat/export-csv", "s:s04", "b:mini/harbor/fix/retry-backoff", "s:s01",
        "n:mbp", "g:mbp/lantern", "s:s06", "b:mbp/lantern/feat/plugin-api", "s:s07", "g:mbp/harbor", "s:s05", "g:mbp/notes",
        "d:lab", "n:studio", "g:studio/tidepool", "s:s11", "b:studio/tidepool/perf/virtual-list", "s:s09", "s:s08",
        "b:studio/tidepool/fix/a11y-labels", "s:s10", "n:build-01", "g:build-01/fieldnotes", "s:s12", "s:s14", "b:build-01/fieldnotes/docs/getting-started", "s:s13", "n:build-02", "n:win-pc", "g:win-pc/beacon", "s:s16",
    ]
    look = await pg.evaluate("""() => {
      const el = (k) => document.querySelector(`#session-tree [data-row-key="${k}"]`);
      const text = (r) => { const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.textContent.trim() ? 1 : 3 }); const n = w.nextNode(); const g = document.createRange(); g.selectNodeContents(n); return { el: n.parentElement, x: Math.round(g.getBoundingClientRect().left) }; };
      const font = (r) => { const cs = getComputedStyle(text(r).el); return [parseFloat(cs.fontSize), Number(cs.fontWeight), cs.color]; };
      const left = (r, sel) => Math.round(r.querySelector(sel).getBoundingClientRect().left);
      const icons = (r) => [...r.querySelectorAll('svg')].map((s) => s.dataset.hardware ? `hardware:${s.dataset.hardware}` : [...s.classList].find((c) => c.startsWith('lucide-') && c !== 'lucide'));
      const h = (r) => Math.round(r.getBoundingClientRect().height);
      const rule = el('d:studio').querySelector('.bg-hair');
      const lines = [...document.querySelectorAll('#session-tree *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.width <= 1.5 && r.height >= 16; }).length;
      const rows = { domain: el('d:studio'), device: el('n:mini'), repo: el('g:mini/harbor'), branch: el('b:mini/harbor/feat/export-csv'), session: el('s:s04'), main: el('s:s03') };
      return {
        font: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, font(r)])),
        height: Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, h(r)])),
        text: { device: text(rows.device).x, repo: text(rows.repo).x, branch: text(rows.branch).x, session: text(rows.session).x, main: text(rows.main).x },
        marks: {
          device: left(rows.device, 'svg'),
          repoChevron: left(rows.repo, '.lucide-chevron-right'),
          branchChevron: left(rows.branch, '.lucide-chevron-right'),
          folder: left(rows.repo, '.lucide-folder'),
          branch: left(rows.branch, '.lucide-git-fork'),
          session: left(rows.session, '.mark'),
          main: left(rows.main, '.mark'),
        },
        icons: { domain: icons(rows.domain), device: icons(rows.device), repo: icons(rows.repo), branch: icons(rows.branch) },
        hardware: ['n:mini', 'n:mbp', 'n:studio', 'n:build-01', 'n:build-02'].map((k) => el(k).querySelector('[data-hardware]')?.dataset.hardware),
        repoText: rows.repo.innerText.replace(/\\s+/g, ' '), branchText: rows.branch.textContent.trim(),
        rule: rule ? Math.round(rule.getBoundingClientRect().height) : null,
        lines,
      };
    }""")
    text = await pg.evaluate("(() => { const p = document.createElement('i'); p.style.color = 'var(--color-text)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()")
    f = look["font"]
    assert f["device"][:2] == f["repo"][:2] == [14, 500] and f["device"][2] == f["repo"][2] == text, f
    assert f["domain"][0] == 13 and f["session"][:2] == [14, 400] and f["branch"][0] == 13, f
    h = look["height"]
    assert h["device"] == h["repo"] == h["branch"] == h["session"] == 30, h
    m = look["marks"]
    # The repository steps in from its device; the worktree's chevron and glyph align with the repository's; every session one deeper.
    assert m["device"] < m["repoChevron"] == m["branchChevron"] < m["folder"] == m["branch"] < m["session"] == m["main"], m
    assert look["text"]["session"] == look["text"]["main"], look["text"]
    assert look["icons"]["domain"] == [] and look["icons"]["device"][0] == "hardware:mini" and look["icons"]["branch"][:2] == ["lucide-chevron-right", "lucide-git-fork"], look["icons"]
    assert "lucide-folder" in look["icons"]["repo"] and "lucide-house" not in look["icons"]["repo"], look["icons"]
    assert await row(pg, "b:mini/harbor/feat/export-csv").get_attribute("aria-expanded") == "true"
    assert look["hardware"] == ["mini", "laptop", "studio", "server", "server"], look["hardware"]
    assert look["repoText"] == "harbor · main" and look["branchText"] == "feat/export-csv", (look["repoText"], look["branchText"])
    assert look["rule"] == 1 and look["lines"] == 0, (look["rule"], look["lines"])
    labels = await pg.evaluate("['d:studio','n:build-02','g:mini/harbor','b:mini/harbor/feat/export-csv'].map((k) => document.querySelector(`#session-tree [data-row-key=\"${k}\"]`).getAttribute('aria-label'))")
    assert labels == ["工坊，已展开", "build-02，离线", "harbor · main，工坊 · Mac mini", "harbor · feat/export-csv"], labels
    levels = await pg.evaluate("['d:studio','n:mini','g:mini/harbor','s:s03','b:mini/harbor/feat/export-csv','s:s04'].map((k) => document.querySelector(`#session-tree [data-row-key=\"${k}\"]`).getAttribute('aria-level'))")
    assert levels == ["1", "2", "3", "4", "4", "5"], levels
    # Branch glyphs belong to the list's worktree rows only: none in the title bar's subline or in scheduled tasks.
    glyphs = "document.querySelectorAll('#root :is(.lucide-git-branch, .lucide-git-branch-plus, .lucide-folder-git-2):not(#session-tree *)').length"
    await pg.evaluate(f"{ST}.openSession('s10')")
    await still(pg)
    subline = await pg.evaluate(glyphs)
    await pg.evaluate(f"{ST}.setModule('tasks')")
    await still(pg)
    assert (subline, await pg.evaluate(glyphs)) == (0, 0)
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_fold(browser, base):
    """Domains, devices, repositories and worktrees fold on their own; folding asks nothing; search unfolds; opening reveals."""
    pg = await tall(browser, base)
    domain, device, repo = row(pg, "d:studio"), row(pg, "n:mbp"), row(pg, "g:mbp/lantern")
    wt = row(pg, "b:mbp/lantern/feat/plugin-api")
    other_wt = row(pg, "b:mini/harbor/feat/export-csv")
    chevron = ".lucide-chevron-right"
    assert not await domain.locator(chevron).count()
    assert not await device.locator(chevron).is_visible()
    await device.hover()
    assert await device.locator(chevron).is_visible()
    assert (await repo.locator(chevron).bounding_box())["x"] < (await repo.locator(".lucide-folder").bounding_box())["x"]
    assert round((await wt.locator(chevron).bounding_box())["x"]) == round((await repo.locator(chevron).bounding_box())["x"])

    # Folding a worktree hides its sessions, shows its most urgent mark at the end, and yields the end to hover actions.
    assert await wt.get_attribute("aria-expanded") == "true"
    await wt.click()
    await pg.mouse.move(700, 300)
    await still(pg)
    assert await wt.get_attribute("aria-expanded") == "false" and not await row(pg, "s:s07").count()
    assert await wt.locator(".dot[data-attention='needs_you']").is_visible(), "a folded worktree shows its most urgent session"
    await wt.hover()
    await still(pg)
    assert not await wt.locator(".dot").is_visible(), "hover actions replace the folded worktree's mark"
    assert await wt.locator("[data-row-actions] button").evaluate_all("bs => bs.map((b) => b.ariaLabel)") == ["更多", "新会话"]
    await pg.mouse.move(700, 300)
    await still(pg)
    # Search unfolds a folded worktree and clearing puts the worktree fold back.
    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('plugin')")
    await still(pg)
    assert await keys(pg) == ["d:studio", "n:mbp", "g:mbp/lantern", "b:mbp/lantern/feat/plugin-api", "s:s07"]
    assert await wt.get_attribute("aria-expanded") == "true"
    await pg.evaluate(f"{ST}.setQuery(''); {ST}.setSearchOpen(false)")
    await still(pg)
    assert await wt.get_attribute("aria-expanded") == "false" and not await row(pg, "s:s07").count(), "clearing search puts the worktree fold back"

    # Also fold a sibling worktree elsewhere; opening s07 must leave unrelated worktrees folded.
    await other_wt.click()
    await pg.mouse.move(700, 300)
    await still(pg)
    assert await other_wt.get_attribute("aria-expanded") == "false" and await other_wt.locator(".dot[data-attention='done']").is_visible()

    await repo.click()
    await pg.mouse.move(700, 300)
    await still(pg)
    assert await repo.get_attribute("aria-expanded") == "false" and not await row(pg, "s:s07").count()
    assert await repo.locator(".dot").count() == 1, "a folded repository shows its most urgent session"
    await device.click()
    await still(pg)
    assert not await repo.count() and await device.locator(chevron).is_visible()
    await device.click()
    await still(pg)
    assert await repo.get_attribute("aria-expanded") == "false", "a device unfolding keeps its repositories as they were"
    await domain.click()
    await still(pg)
    assert await keys(pg) == ["d:studio", "d:lab", "n:studio", "g:studio/tidepool", "s:s11", "b:studio/tidepool/perf/virtual-list", "s:s09", "s:s08", "b:studio/tidepool/fix/a11y-labels", "s:s10", "n:build-01", "g:build-01/fieldnotes", "s:s12", "s:s14", "b:build-01/fieldnotes/docs/getting-started", "s:s13", "n:build-02", "n:win-pc", "g:win-pc/beacon", "s:s16"]
    assert await domain.locator(chevron).is_visible() and await domain.get_attribute("aria-label") == "工坊，已收起"
    assert await pg.evaluate(REQUESTS) == 0
    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('plugin')")
    await still(pg)
    assert await keys(pg) == ["d:studio", "n:mbp", "g:mbp/lantern", "b:mbp/lantern/feat/plugin-api", "s:s07"]
    await pg.evaluate(f"{ST}.setQuery(''); {ST}.setSearchOpen(false)")
    await still(pg)
    assert (await keys(pg))[:2] == ["d:studio", "d:lab"], "closing search puts the folds back"
    await pg.evaluate(f"{ST}.openSession('s07')")
    await still(pg)
    assert await row(pg, "s:s07").is_visible()
    assert [await row(pg, k).get_attribute("aria-expanded") for k in ("d:studio", "n:mbp", "g:mbp/lantern", "b:mbp/lantern/feat/plugin-api")] == ["true"] * 4
    assert await other_wt.get_attribute("aria-expanded") == "false", "opening s07 unfolds only the rows above it"

    # A session created inside a folded worktree (under a folded domain) unfolds the worktree and everything above it.
    await pg.evaluate(f"{ST}.setExpanded('d:studio', false)")
    await still(pg)
    made = await pg.evaluate(f"""{ST}.create({{machine: "mini", repo: "harbor", branch: "feat/export-csv", agent: "claude"}}, "看看")""")
    await still(pg)
    assert await row(pg, f"s:{made}").is_visible(), "a session made in a folded worktree is in view"
    assert await other_wt.get_attribute("aria-expanded") == "true"

    # Opening a session from the folded rail unfolds its worktree too.
    await wt.click()
    await still(pg)
    assert await wt.get_attribute("aria-expanded") == "false"
    await pg.evaluate(f"{ST}.setSidebar('rail')")
    await still(pg)
    rail_btn = pg.locator("nav[aria-label='模块'] button[aria-label='插件接口草案']")
    await rail_btn.click()
    await pg.evaluate(f"{ST}.setSidebar('docked')")
    await still(pg)
    assert await wt.get_attribute("aria-expanded") == "true" and await row(pg, "s:s07").is_visible()
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_fold_keys(browser, base):
    """← folds, then climbs; → unfolds, then steps in; Return toggles (worktrees included); Tab leaves the whole list."""
    pg = await tall(browser, base, "theme=dark")
    tree = pg.get_by_role("tree")
    await tree.focus()

    async def cursor(key, expect):
        await pg.keyboard.press(key)
        active = tree.locator("[data-cursor]")
        assert await active.get_attribute("data-row-key") == expect, (key, await active.get_attribute("data-row-key"), expect)
        assert await tree.get_attribute("aria-activedescendant") == await active.get_attribute("id")

    await cursor("Home", "d:studio")
    await cursor("ArrowDown", "n:mini")
    await cursor("ArrowDown", "g:mini/harbor")
    await cursor("ArrowRight", "s:s02")
    await cursor("ArrowLeft", "g:mini/harbor")
    await cursor("ArrowLeft", "g:mini/harbor")
    assert await row(pg, "g:mini/harbor").get_attribute("aria-expanded") == "false"
    await cursor("ArrowLeft", "n:mini")
    await cursor("ArrowLeft", "n:mini")
    assert await row(pg, "n:mini").get_attribute("aria-expanded") == "false"
    await cursor("ArrowLeft", "d:studio")
    await cursor("ArrowDown", "n:mini")
    await cursor("Enter", "n:mini")
    assert await row(pg, "n:mini").get_attribute("aria-expanded") == "true"
    await cursor("ArrowDown", "g:mini/harbor")
    await cursor("ArrowRight", "g:mini/harbor")
    assert await row(pg, "g:mini/harbor").get_attribute("aria-expanded") == "true"
    await cursor("ArrowDown", "s:s02")
    await cursor("ArrowDown", "s:s03")
    await cursor("ArrowDown", "s:s15")
    await cursor("ArrowLeft", "g:mini/harbor")
    for _ in range(4):
        await pg.keyboard.press("ArrowDown")
    await cursor("ArrowDown", "s:s04")
    await cursor("ArrowLeft", "b:mini/harbor/feat/export-csv")
    # Return toggles a worktree row.
    await cursor("Enter", "b:mini/harbor/feat/export-csv")
    assert await row(pg, "b:mini/harbor/feat/export-csv").get_attribute("aria-expanded") == "false" and not await row(pg, "s:s04").count()
    await cursor("Enter", "b:mini/harbor/feat/export-csv")
    assert await row(pg, "b:mini/harbor/feat/export-csv").get_attribute("aria-expanded") == "true" and await row(pg, "s:s04").is_visible()
    # ← folds an open worktree, then climbs to its repository; → unfolds a folded worktree, then steps into its first session.
    await cursor("ArrowLeft", "b:mini/harbor/feat/export-csv")
    assert await row(pg, "b:mini/harbor/feat/export-csv").get_attribute("aria-expanded") == "false" and not await row(pg, "s:s04").count()
    await cursor("ArrowLeft", "g:mini/harbor")
    await cursor("ArrowDown", "s:s02")
    await cursor("ArrowDown", "s:s03")
    await cursor("ArrowDown", "s:s15")
    await cursor("ArrowDown", "b:mini/harbor/feat/export-csv")
    await cursor("ArrowRight", "b:mini/harbor/feat/export-csv")
    assert await row(pg, "b:mini/harbor/feat/export-csv").get_attribute("aria-expanded") == "true"
    await cursor("ArrowRight", "s:s04")
    await cursor("ArrowLeft", "b:mini/harbor/feat/export-csv")
    await cursor("ArrowLeft", "b:mini/harbor/feat/export-csv")
    await cursor("ArrowLeft", "g:mini/harbor")
    await pg.keyboard.press("Tab")
    assert await tree.evaluate("el => !el.contains(document.activeElement) && document.activeElement !== el")
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def reorder(browser, base):
    pg = await tall(browser, base, "theme=dark")
    await pg.evaluate(SLIDES)
    mbp = ["g:mbp/lantern", "s:s06", "b:mbp/lantern/feat/plugin-api", "s:s07", "g:mbp/harbor", "s:s05"]
    mini = ["n:mini", "g:mini/harbor", "s:s03", "s:s01"]
    start_mbp, start_mini = await tops(pg, mbp), await tops(pg, mini)

    # A repository with nothing under it: only its row comes up, and its siblings above make room as it rises.
    x, _ = await lift(pg, "g:mbp/notes")
    assert await pg.evaluate(LIFTED) == [["g:mbp/notes", "only"]]
    assert await pg.evaluate("document.documentElement.hasAttribute('data-list-sorting')")
    await over(pg, x, "g:mbp/lantern")
    assert await tops(pg, mbp) == [y + 30 for y in start_mbp], "the siblings slide down by the block"
    assert await tops(pg, mini) == start_mini, "another device's rows stay"
    slides = await pg.evaluate("window.slides")
    assert ["g:mbp/lantern", FAST] in slides and ["s:s07", FAST] in slides, slides
    assert await pg.evaluate(REQUESTS) == 0
    await drop(pg)
    assert await keys(pg, "g:mbp/") == ["g:mbp/notes", "g:mbp/lantern", "g:mbp/harbor"]
    assert await saved(pg) == {"pins": [], "orders": {"repos/mbp": ["mbp/notes", "mbp/lantern", "mbp/harbor"]}}, await saved(pg)
    assert await pg.evaluate(REQUESTS) == 0, "the order is this client's own: nothing goes to the hub"
    assert not await pg.evaluate("document.documentElement.hasAttribute('data-list-sorting')")

    # A repository with branches comes up with every visible row under it; Esc puts it back where it was.
    before = await tops(pg, mbp)
    x, _ = await lift(pg, "g:mbp/lantern")
    assert await pg.evaluate(LIFTED) == [["g:mbp/lantern", "first"], ["s:s06", "mid"], ["b:mbp/lantern/feat/plugin-api", "mid"], ["s:s07", "last"]]
    await over(pg, x, "g:mbp/notes")
    await pg.evaluate("window.slides = []")
    await pg.keyboard.press("Escape")
    await pg.locator("#session-tree [data-lift]").first.wait_for(state="detached")
    await still(pg)
    slides = await pg.evaluate("window.slides")
    assert ["g:mbp/lantern", FAST, "settle"] in slides and ["g:mbp/notes", FAST, "settle"] in slides, slides
    assert await tops(pg, mbp) == before and (await saved(pg))["orders"]["repos/mbp"] == ["mbp/notes", "mbp/lantern", "mbp/harbor"]
    await pg.mouse.up()

    # Esc with the button still down, released later back on the same row: that release is no click (the domain
    # stays open), and the next press is a click of its own.
    tree = await keys(pg)
    x, y = await lift(pg, "d:studio")
    await pg.keyboard.press("Escape")
    await pg.locator("#session-tree [data-lift]").first.wait_for(state="detached")
    await still(pg)
    await pg.mouse.move(x, y, steps=3)
    await pg.mouse.up()
    await still(pg)
    assert await keys(pg) == tree, "the release after Esc folded or opened the row under it"
    await row(pg, "d:studio").click(position={"x": 70, "y": 10})
    await still(pg)
    assert "n:mini" not in await keys(pg), "the next click is swallowed"
    await row(pg, "d:studio").click(position={"x": 70, "y": 10})
    await still(pg)
    assert await keys(pg) == tree

    # It never leaves its device: pushed up into another device it stops at its first sibling's top, the other
    # device stays put, and letting go there puts it back.
    first = (await tops(pg, ["g:mbp/notes"]))[0]
    x, _ = await lift(pg, "g:mbp/harbor")
    await pg.mouse.move(x, (await row(pg, "g:mini/harbor").bounding_box())["y"], steps=8)
    await still(pg)
    assert round((await pg.locator("#session-tree [data-lift]").first.bounding_box())["y"]) >= first
    assert await tops(pg, mini) == start_mini
    await drop(pg)
    assert await keys(pg, "g:mbp/") == ["g:mbp/notes", "g:mbp/lantern", "g:mbp/harbor"]

    # A folded repository moves folded and stays folded; the click that ends the drag does not fold the row under it.
    await row(pg, "g:mbp/lantern").click()
    await still(pg)
    x, _ = await lift(pg, "g:mbp/lantern")
    assert await pg.evaluate(LIFTED) == [["g:mbp/lantern", "only"]]
    await over(pg, x, "g:mbp/harbor")
    await pg.evaluate("window.slides = []")
    await drop(pg)
    assert ["g:mbp/lantern", FAST, "settle"] in await pg.evaluate("window.slides"), "the dropped block settles into its gap"
    assert await keys(pg, "g:mbp/") == ["g:mbp/notes", "g:mbp/harbor", "g:mbp/lantern"]
    assert [await row(pg, k).get_attribute("aria-expanded") for k in ("g:mbp/lantern", "g:mbp/harbor")] == ["false", "true"]

    # After a reload the order is still there.
    await pg.reload()
    await pg.wait_for_function("() => !!window.coveDebug && document.querySelector('#session-tree [data-row-key]')")
    await still(pg)
    assert await keys(pg, "g:mbp/") == ["g:mbp/notes", "g:mbp/harbor", "g:mbp/lantern"]
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def reduced(browser, base):
    pg = await tall(browser, base, "theme=light")
    await pg.emulate_media(reduced_motion="reduce")
    await pg.evaluate(SLIDES)
    x, _ = await lift(pg, "g:mbp/notes")
    await over(pg, x, "g:mbp/harbor")
    await drop(pg)
    assert await pg.evaluate("window.slides") == []
    assert await keys(pg, "g:mbp/") == ["g:mbp/lantern", "g:mbp/notes", "g:mbp/harbor"]
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_order(browser, base):
    """D114: a repository comes up with its visible block; siblings give way; Esc and the device's bounds hold it."""
    await reorder(browser, base)
    await reduced(browser, base)


async def levels(browser, base):
    """D207: domains, devices, branches (the primary checkout among them) and sessions each reorder among their siblings."""
    pg = await tall(browser, base)
    x, _ = await lift(pg, "d:lab")
    lifted = await pg.evaluate(LIFTED)
    assert lifted[0] == ["d:lab", "first"] and lifted[-1] == ["s:s16", "last"] and len(lifted) == 19, lifted
    await over(pg, x, "d:studio")
    await drop(pg)
    assert await keys(pg, "d:") == ["d:lab", "d:studio"]

    x, _ = await lift(pg, "n:mbp")
    await over(pg, x, "n:mini")
    await drop(pg)
    assert await keys(pg, "n:") == ["n:studio", "n:build-01", "n:build-02", "n:win-pc", "n:mbp", "n:mini"]

    # A worktree moved above the primary checkout: the primary gets its own row, with the branch glyph.
    assert not await row(pg, "b:mini/harbor/main").count()
    x, _ = await lift(pg, "b:mini/harbor/fix/retry-backoff")
    await over(pg, x, "s:s02")
    await drop(pg)
    assert await keys(pg, "b:mini/harbor/") == ["b:mini/harbor/fix/retry-backoff", "b:mini/harbor/main", "b:mini/harbor/feat/export-csv"]
    assert await row(pg, "b:mini/harbor/main").locator(".lucide-git-branch").count() == 1
    assert await row(pg, "g:mini/harbor").evaluate("(r) => r.innerText.replace(/\\s+/g, ' ')") == "harbor · main", "the repository keeps naming its primary branch"

    # Dragging a folded worktree lifts only its single row and keeps it folded after the drop.
    folded_wt = row(pg, "b:mini/harbor/feat/export-csv")
    await folded_wt.click()
    await still(pg)
    assert await folded_wt.get_attribute("aria-expanded") == "false" and not await row(pg, "s:s04").count()
    x, _ = await lift(pg, "b:mini/harbor/feat/export-csv")
    assert await pg.evaluate(LIFTED) == [["b:mini/harbor/feat/export-csv", "only"]]
    await over(pg, x, "b:mini/harbor/main")
    await drop(pg)
    assert await keys(pg, "b:mini/harbor/") == ["b:mini/harbor/fix/retry-backoff", "b:mini/harbor/feat/export-csv", "b:mini/harbor/main"]
    assert await folded_wt.get_attribute("aria-expanded") == "false" and not await row(pg, "s:s04").count()

    x, _ = await lift(pg, "s:s14")
    await over(pg, x, "s:s12")
    await drop(pg)
    order = await pg.evaluate(KEYS)
    assert order[order.index("g:build-01/fieldnotes") + 1 :][:2] == ["s:s14", "s:s12"]

    layout = await saved(pg)
    assert layout["orders"]["domains"] == ["lab", "studio"]
    assert layout["orders"]["devices/studio"] == ["mbp", "mini"]
    assert layout["orders"]["branches/mini/harbor"][0] == "mini/harbor/fix/retry-backoff"
    assert layout["orders"]["sessions/build-01/fieldnotes/main"] == ["s14", "s12"]
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_edges(browser, base):
    """D118: near the list's edges it scrolls under a lifted block; one release makes one move."""
    pg = await open_desktop(browser, base, height=520)
    pg.set_default_timeout(4000)
    await still(pg)
    scroll = pg.locator("#session-tree")
    box = await scroll.bounding_box()
    assert await scroll.evaluate("el => el.scrollHeight > el.clientHeight * 2 && el.scrollTop === 0")
    x, _ = await lift(pg, "n:mini")
    # One pointer event at each edge: the scrolling after it comes from the gesture.
    await pg.mouse.move(x, box["y"] + box["height"] - 4)
    await pg.wait_for_function("() => { const el = document.getElementById('session-tree'); return el.scrollTop + el.clientHeight >= el.scrollHeight - 1; }")
    assert await pg.locator("#session-tree [data-lift]").count() > 0, "the lifted block stays drawn while the list scrolls away"
    await pg.mouse.move(x, box["y"] + 4)
    await pg.wait_for_function("() => document.getElementById('session-tree').scrollTop === 0")
    await over(pg, x, "n:mbp")
    await drop(pg)
    assert await saved(pg) == {"pins": [], "orders": {"devices/studio": ["mbp", "mini"]}}, await saved(pg)
    assert (await keys(pg, "n:"))[:2] == ["n:mbp", "n:mini"]
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_moves(browser, base):
    """D119: the screen reader's Move Up / Move Down and ⌥↑ ⌥↓ step one slot, said aloud, sliding both blocks."""
    pg = await tall(browser, base, "theme=dark")
    await pg.evaluate(SLIDES)

    def action(key, label):
        return pg.locator(f"#session-tree [role=none]:has(> * > [data-row-key='{key}'], > [data-row-key='{key}']) fieldset").get_by_role("button", name=label, exact=True)

    up, down = action("g:mbp/notes", "上移"), action("g:mbp/notes", "下移")
    assert await action("g:mbp/lantern", "上移").is_disabled() and await down.is_disabled()
    await up.evaluate("b => b.click()")
    await still(pg)
    assert await keys(pg, "g:mbp/") == ["g:mbp/lantern", "g:mbp/notes", "g:mbp/harbor"]
    assert await pg.get_by_role("status").filter(has_text="notes").inner_text() == "notes，第 2 项，共 3 项"
    slides = await pg.evaluate("window.slides.splice(0)")
    assert ["g:mbp/notes", FAST, "settle"] in slides and ["g:mbp/harbor", FAST, "settle"] in slides and ["s:s05", FAST, "settle"] in slides, slides
    tree = pg.get_by_role("tree")
    await tree.focus()
    await pg.evaluate(f"{ST}.setCursor('s:s12')")
    await pg.keyboard.press("Alt+ArrowDown")
    await still(pg)
    order = await pg.evaluate(KEYS)
    assert order.index("s:s14") < order.index("s:s12")
    assert await pg.get_by_role("status").filter(has_text="新手指南第二章").inner_text() == "新手指南第二章，第 2 项，共 2 项"
    await pg.keyboard.press("Alt+ArrowDown")
    await still(pg)
    assert (await pg.evaluate(KEYS)).index("s:s14") < (await pg.evaluate(KEYS)).index("s:s12"), "the last slot stays put"
    await pg.emulate_media(reduced_motion="reduce")
    await pg.evaluate("window.slides = []")
    await down.evaluate("b => b.click()")
    await still(pg)
    assert await keys(pg, "g:mbp/") == ["g:mbp/lantern", "g:mbp/harbor", "g:mbp/notes"]
    assert await pg.evaluate("window.slides") == []
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def pins(browser, base):
    """D208: pinning a repository from its menu puts it under “Pinned” with where it is from; unpinning puts it back."""
    pg = await tall(browser, base)

    async def menu(key, item):
        await row(pg, key).click(button="right")
        await pg.get_by_role("menu").wait_for()
        await pg.get_by_role("menuitem", name=item).click()
        await pg.get_by_role("menu").wait_for(state="detached")
        await still(pg)

    await menu("g:mbp/harbor", "置顶仓库")
    assert (await keys(pg))[:4] == ["pins", "g:mbp/harbor", "s:s05", "d:studio"]
    assert await row(pg, "g:mbp/harbor").inner_text() == "harbor\n· main\n工坊 · MacBook Pro"
    assert await keys(pg, "g:mbp/") == ["g:mbp/harbor", "g:mbp/lantern", "g:mbp/notes"], "pinned once, hidden from its device"
    assert await pg.get_by_role("status").filter(has_text="harbor").inner_text() == "harbor，已置顶"
    await menu("g:studio/tidepool", "置顶仓库")
    assert (await keys(pg, "g:"))[:2] == ["g:studio/tidepool", "g:mbp/harbor"], "a new pin goes on top"
    assert await keys(pg, "n:") == ["n:mini", "n:mbp", "n:build-01", "n:build-02", "n:win-pc"], "a device with every repository pinned leaves"
    x, _ = await lift(pg, "g:mbp/harbor")
    await over(pg, x, "g:studio/tidepool")
    await drop(pg)
    assert (await keys(pg, "g:"))[:2] == ["g:mbp/harbor", "g:studio/tidepool"]
    await pg.reload()
    await pg.wait_for_function("() => !!window.coveDebug && document.querySelector('#session-tree [data-row-key]')")
    await still(pg)
    assert await saved(pg) == {"pins": ["mbp/harbor", "studio/tidepool"], "orders": {}}, await saved(pg)
    assert (await keys(pg, "g:"))[:2] == ["g:mbp/harbor", "g:studio/tidepool"]
    await menu("g:mbp/harbor", "取消置顶")
    assert await keys(pg, "g:mbp/") == ["g:mbp/lantern", "g:mbp/harbor", "g:mbp/notes"], "back in its own slot"
    await menu("g:studio/tidepool", "取消置顶")
    assert "pins" not in await keys(pg) and await keys(pg, "n:") == ["n:mini", "n:mbp", "n:studio", "n:build-01", "n:build-02", "n:win-pc"]
    assert await pg.evaluate(REQUESTS) == 0
    assert not pg.errors, pg.errors
    await pg.close()


async def terminals(browser, base):
    """One row per live terminal. Ordinary rows open, close, search and archive it."""
    pg = await tall(browser, base, "lang=en")
    try:
        assert await row(pg, "s:s02").is_visible()
        assert await row(pg, "s:s02").get_attribute("aria-label") == "zsh, Terminal, idle"
        assert await row(pg, "s:s02").locator(".mark[data-agent=shell] svg [stroke=currentColor]").count() == 1
        assert await row(pg, "s:s03").is_visible() and not await row(pg, "s:s17").count()
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('dev shell')")
        await still(pg)
        assert not await keys(pg, "s:")
        # The agent exits on its own. The shell can accept input again, with no close request from Cove.
        await pg.evaluate("""async () => {
            const {useStore} = await import('/src/store.ts');
            const {closeSession} = await import('/src/shared.ts');
            useStore.setState(({snap}) => ({snap: closeSession(snap, 's03', 'exit')}));
        }""")
        assert await pg.evaluate(REQUESTS) == 0
        await still(pg)
        assert await keys(pg, "s:") == ["s:s17"]
        await pg.evaluate(f"{ST}.setSearchOpen(false)")
        await still(pg)
        terminal = row(pg, "s:s13")
        await terminal.click()
        await still(pg)
        opened = await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'open')")
        assert opened == [{"action": "open", "session": "s13", "machine": "build-01", "face": "terminal"}], opened
        assert await pg.evaluate(f"{ST}.domain") == "lab"
        await terminal.click(button="right")
        await pg.get_by_role("menuitem", name="Close Session").click()
        await still(pg)
        assert not await row(pg, "b:build-01/fieldnotes/docs/getting-started").count()
        assert await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'close' && x.session === 's13')") == [
            {"action": "close", "session": "s13", "machine": "build-01"}]
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('zsh')")
        await still(pg)
        assert await keys(pg, "s:") == ["s:s02"]
        assert await keys(pg, "a:") == ["a:s13", "a:a03"]
        # Closed shells have no conversation or resume action, even when the checkout still exists.
        archived = row(pg, "a:a03")
        await archived.click()
        await still(pg)
        assert "Closed" in await pg.locator("main").inner_text()
        assert not await pg.locator("main [data-prompt], main [aria-haspopup=menu]").count()
        assert not await pg.get_by_role("button", name="Resume session").count()
        await archived.click(button="right")
        await still(pg)
        assert not await pg.get_by_role("menu").count()
        # Empty titles from a hub use the localized terminal name in both the label and the visible text.
        await pg.evaluate("""async () => {
            const {useStore} = await import('/src/store.ts');
            const blank = x => x.agent === 'shell' ? {...x, title: ''} : x;
            useStore.setState(({snap}) => ({query: 'Terminal', archiveOpen: true,
              snap: {...snap, sessions: snap.sessions.map(blank), archived: snap.archived.map(blank)}}));
        }""")
        await still(pg)
        assert "s:s02" in await keys(pg, "s:") and "a:a03" in await keys(pg, "a:")
        for key in ("s:s02", "a:a03"):
            assert await row(pg, key).inner_text() == "Terminal"
            label = await row(pg, key).get_attribute("aria-label")
            assert label == "Terminal, idle", (key, label)
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def close_shared_terminal(browser, base):
    pg = await tall(browser, base, "lang=en")
    try:
        await row(pg, "s:s03").click(button="right")
        await pg.get_by_role("menuitem", name="Close Session").click()
        await still(pg)
        assert await pg.evaluate("window.coveDebug.log().filter(x => x.action === 'close')") == [
            {"action": "close", "session": "s03", "machine": "mini"}]
        assert not await row(pg, "s:s17").count()
        await pg.evaluate(f"{ST}.setArchiveOpen(true)")
        await still(pg)
        assert await row(pg, "a:s03").is_visible() and await row(pg, "a:s17").is_visible()
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def menus(browser, base):
    """D209: a repository's or worktree's menu has no caption and no New Session Here, offering Open Terminal Here; whole-row hover shows the place hint."""
    pg = await tall(browser, base)
    caption = "() => document.querySelectorAll('[role=menu] [data-menu-caption]').length"
    items = "() => [...document.querySelectorAll('[role=menu] [role=menuitem]')].map((i) => [i.textContent.trim(), i.matches('[aria-disabled=true], [data-disabled]')])"

    async def opened(key):
        await row(pg, key).click(button="right")
        await pg.get_by_role("menu").wait_for()
        await still(pg)
        return await pg.evaluate(caption), await pg.evaluate(items)

    caps, listed = await opened("g:mini/harbor")
    assert caps == 0, "repository menu must have no caption"
    assert listed == [["在此处打开终端", False], ["置顶仓库", False], ["移除项目", True]], listed
    assert await row(pg, "s:s02").is_visible()
    await pg.get_by_role("menuitem", name="在此处打开终端").click()
    await still(pg)
    made = await pg.evaluate("window.coveDebug.log().filter((x) => x.action === 'create')")
    assert len(made) == 1 and made[0]["agent"] == "shell" and made[0]["machine"] == "mini", made
    assert await pg.evaluate(f"[{ST}.detail.id, {ST}.detail.face]") == [made[0]["session"], "terminal"]
    assert await row(pg, f"s:{made[0]['session']}").get_attribute("aria-selected") == "true"

    # Another domain's checkout: its terminal opens there and the window works in that domain; a running one reopens.
    assert await pg.evaluate(f"{ST}.domain") == "studio"
    caps, listed = await opened("b:studio/tidepool/perf/virtual-list")
    assert caps == 0 and [x[0] for x in listed] == ["在此处打开终端"], (caps, listed)
    await pg.get_by_role("menuitem", name="在此处打开终端").click()
    await still(pg)
    made = await pg.evaluate("window.coveDebug.log().filter((x) => x.action === 'create')")
    assert len(made) == 2 and made[1]["machine"] == "studio" and await pg.evaluate(f"{ST}.domain") == "lab", made
    caps, listed = await opened("g:studio/tidepool")
    assert caps == 0 and [x[0] for x in listed] == ["在此处打开终端", "置顶仓库", "移除项目"], (caps, listed)
    await pg.keyboard.press("Escape")
    await still(pg)
    await row(pg, "s:s09").click()
    await still(pg)
    assert await pg.evaluate(f"[{ST}.detail.id, {ST}.detail.face]") == ["s09", "terminal"]
    caps, listed = await opened("b:mbp/lantern/feat/plugin-api")
    assert caps == 0 and [x[0] for x in listed] == ["在此处打开终端"], (caps, listed)
    await pg.keyboard.press("Escape")
    await still(pg)
    # New Session on a repository or worktree row comes from the hover ✎ button, working in that row's domain.
    wt = row(pg, "b:mbp/lantern/feat/plugin-api")
    await wt.hover()
    await wt.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.locator("main [data-target-row] button").all_text_contents() == ["MacBook Pro", "lantern · feat/plugin-api"]
    assert await pg.evaluate(f"{ST}.domain") == "studio"
    tidepool = row(pg, "g:studio/tidepool")
    await tidepool.hover()
    await tidepool.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.evaluate(f"{ST}.domain") == "lab", "a new session from a row works in that row's domain"
    # Session rows keep New Session Here in their menu.
    caps, listed = await opened("s:s07")
    assert caps == 0 and listed[0] == ["在此处新建会话", False], (caps, listed)
    await pg.keyboard.press("Escape")
    await still(pg)
    await pg.evaluate(f"{ST}.setConnection('machine')")
    await still(pg)
    caps, listed = await opened("g:mini/harbor")
    assert caps == 0 and listed == [["在此处打开终端", True], ["置顶仓库", False], ["移除项目", True]], (caps, listed)
    await pg.keyboard.press("Escape")
    await still(pg)
    await pg.evaluate(f"{ST}.setConnection('sample')")
    await still(pg)
    repo = row(pg, "g:mbp/harbor")
    await repo.hover()
    assert await repo.locator("[data-row-actions] button").evaluate_all("bs => bs.map((b) => b.ariaLabel)") == ["更多", "新会话"]

    # Whole-row hover hint: fires after delay.hint from a point away from the name, stays anchored under the name,
    # and never fires while a drag is armed or lifted, while a menu is open, or while renaming.
    await pg.mouse.move(700, 300)
    await still(pg)
    await freeze_clock(pg)
    hint = pg.locator("[data-place-hint]")

    async def rest(x, y):
        await pg.mouse.move(x, y, steps=2)
        await pg.clock.run_for(HINT_MS - 1)
        assert await hint.count() == 0, "hint appeared before delay.hint"
        await pg.clock.run_for(1)
        await hint.wait_for()

    rbox = await repo.bounding_box()
    folder = await repo.locator(".lucide-folder").bounding_box()
    # A point in the empty space right of "harbor · main", outside the name span.
    far_x = rbox["x"] + rbox["width"] - 70
    name_right = await repo.evaluate("""(el) => {
        const s = el.querySelector('.lucide-folder').parentElement;
        return s.getBoundingClientRect().right;
    }""")
    assert far_x > name_right + 4, (far_x, name_right)
    ry = rbox["y"] + rbox["height"] / 2
    await rest(far_x, ry)
    said = (await hint.inner_text()).split("\n")
    assert said[:3] == ["主工作目录", "harbor · main", "工坊 · MacBook Pro"] and said[3].startswith("~/"), said
    hbox = await hint.bounding_box()
    assert abs(hbox["x"] - folder["x"]) <= 4 and hbox["y"] >= folder["y"], (hbox, folder)

    # Drag armed (pressed, moved under threshold) closes and suppresses the hint; lifted suppresses it too.
    await pg.mouse.down()
    await pg.mouse.move(far_x, ry + 2)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while a drag is armed"
    await pg.mouse.move(far_x, ry + 8)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while a drag is lifted"
    await pg.keyboard.press("Escape")
    await pg.mouse.up()
    await pg.mouse.move(700, 300)
    await pg.clock.run_for(32)

    # Pressing a row that cannot move (sole repo on mini) or a row's ✎ button and holding past delay.hint also suppresses the hint.
    solo = row(pg, "g:mini/harbor")
    sbox = await solo.bounding_box()
    sx, sy = sbox["x"] + sbox["width"] - 70, sbox["y"] + sbox["height"] / 2
    await pg.mouse.move(sx, sy, steps=2)
    await pg.mouse.down()
    await pg.mouse.move(sx, sy + 2)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while pressing a non-draggable row"
    await pg.mouse.move(700, 300)
    await pg.mouse.up()
    await pg.clock.run_for(32)

    await pg.mouse.move(far_x, ry, steps=2)
    pen = await repo.get_by_role("button", name="新会话").bounding_box()
    px, py = pen["x"] + pen["width"] / 2, pen["y"] + pen["height"] / 2
    await pg.mouse.move(px, py, steps=2)
    await pg.mouse.down()
    await pg.mouse.move(px, py + 2)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while pressing the row's New Session button"
    await pg.mouse.move(700, 300)
    await pg.mouse.up()
    await pg.clock.run_for(32)

    # Open menu suppresses the hint on other rows too.
    await repo.click(button="right")
    await pg.clock.run_for(32)
    await pg.get_by_role("menu").wait_for()
    lantern = row(pg, "g:mbp/lantern")
    lbox = await lantern.bounding_box()
    await pg.mouse.move(lbox["x"] + lbox["width"] - 70, lbox["y"] + lbox["height"] / 2, steps=2)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while a menu is open"
    await pg.keyboard.press("Escape")
    await pg.clock.run_for(200)
    await pg.get_by_role("menu").wait_for(state="detached")
    await pg.mouse.move(700, 300)
    await pg.clock.run_for(32)

    # Renaming a session suppresses the hint.
    await pg.evaluate(f"{ST}.startRename('s05')")
    await pg.clock.run_for(32)
    await pg.mouse.move(far_x, ry, steps=2)
    await pg.clock.run_for(HINT_MS + 100)
    assert await hint.count() == 0, "hint must not open while renaming"
    await pg.evaluate(f"{ST}.cancelRename()")
    await pg.mouse.move(700, 300)
    await pg.clock.run_for(32)

    # Worktree row: resting on its left side (away from the branch icon/name) shows the worktree hint anchored under the name.
    branch = row(pg, "b:mbp/lantern/feat/plugin-api")
    bbox = await branch.bounding_box()
    fork = await branch.locator(".lucide-git-fork").bounding_box()
    left_x = bbox["x"] + 8
    assert left_x < fork["x"] - 4, (left_x, fork)
    await rest(left_x, bbox["y"] + bbox["height"] / 2)
    bsaid = (await hint.inner_text()).split("\n")
    assert bsaid[:3] == ["工作树", "lantern · feat/plugin-api", "工坊 · MacBook Pro"] and bsaid[3].startswith("~/"), bsaid
    bhbox = await hint.bounding_box()
    assert abs(bhbox["x"] - fork["x"]) <= 4 and bhbox["y"] >= fork["y"], (bhbox, fork)
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_identity(browser, base):
    """D111: two clones named harbor on one device are two repositories; the second's New Session goes to the second."""
    pg = await open_desktop(browser, base, "data=empty")
    pg.set_default_timeout(3000)
    await still(pg)
    groups = pg.locator("#session-tree [data-row-key^='g:mini/']")
    assert await groups.evaluate_all("els => els.map((e) => e.dataset.rowKey)") == ["g:mini/harbor", "g:mini/harbor-copy"]
    assert all(x.startswith("harbor") and "/" not in x for x in await groups.all_inner_texts())
    await groups.last.hover()
    await groups.last.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.evaluate("window.coveDebug.log().filter((x) => x.action === 'new').map((x) => x.branch)") == ["mini/harbor-copy/main"]
    await pg.click('main [aria-label="项目"]')
    await still(pg)
    assert await pg.get_by_role("menuitem", name="harbor", exact=True).evaluate_all("rs => rs.map((r) => !!r.querySelector('.lucide-check'))") == [False, True]
    assert not pg.errors, pg.errors
    await pg.close()


async def desktop_empty(browser, base):
    """D112: an imported folder with no sessions sits among its device's repositories and starts a session from its row."""
    pg = await tall(browser, base)
    assert await keys(pg, "g:") == ["g:mini/harbor", "g:mbp/lantern", "g:mbp/harbor", "g:mbp/notes", "g:studio/tidepool", "g:build-01/fieldnotes", "g:win-pc/beacon"]
    notes = row(pg, "g:mbp/notes")
    assert await notes.get_attribute("aria-expanded") is None
    await notes.hover()
    assert await notes.locator("[data-row-actions] button").count() == 2
    await notes.get_by_role("button", name="新会话").click()
    await still(pg)
    assert await pg.locator("main [data-target-row] button").all_text_contents() == ["MacBook Pro", "notes"]
    await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('notes')")
    await still(pg)
    # Search spans every domain: 实验室's fieldnotes matches too, whole.
    assert await keys(pg) == [
        "d:studio", "n:mbp", "g:mbp/notes", "d:lab", "n:build-01", "g:build-01/fieldnotes", "s:s12", "s:s14",
        "b:build-01/fieldnotes/docs/getting-started", "s:s13",
    ], await keys(pg)
    assert not pg.errors, pg.errors
    await pg.close()


async def domains(browser, base):
    """D60: every joined domain in one list, in join order; no switching by keyboard, no caption with a single domain; the rail's dot counts all of them. The domain filter is domain_filter.py's."""
    pg = await tall(browser, base)
    assert await keys(pg, "d:") == ["d:studio", "d:lab"]
    await pg.evaluate(f"{ST}.openSession('s10')")
    await still(pg)
    assert await pg.evaluate(f"[{ST}.domain, {ST}.detail.id]") == ["lab", "s10"], "the window now works in the session's domain"
    assert await keys(pg, "d:") == ["d:studio", "d:lab"] and await row(pg, "s:s05").is_visible(), "the list stays whole"
    assert await row(pg, "s:s10").get_attribute("aria-selected") == "true"
    for sid in await pg.evaluate(f"{ST}.snap.sessions.map((s) => s.id)"):
        await pg.evaluate(f"window.coveDebug.simulate('{sid}', 'running')")
    await still(pg)
    sessions = "document.querySelector('nav[aria-label=\"模块\"] button[aria-label^=\"会话\"] .rail-dot')?.dataset.attention ?? null"
    assert await pg.evaluate(sessions) is None
    await pg.evaluate("window.coveDebug.simulate('s12', 'asking')")
    await still(pg)
    assert await pg.evaluate(sessions) == "needs_you", "a session in the second domain lights the rail"
    await pg.keyboard.press("Control+Meta+Digit1")
    await still(pg)
    assert await pg.evaluate(f"[{ST}.domain, {ST}.detail.id]") == ["lab", "s10"], "no shortcut switches domains"
    assert not pg.errors, pg.errors
    await pg.close()

    pg = await tall(browser, base, "domains=1")
    assert await keys(pg, "d:") == [] and await keys(pg, "n:"), "one domain needs no caption"
    assert not pg.errors, pg.errors
    await pg.close()

    # The worst sample: domains with devices, in join order (a domain with none has nothing to list); a long name
    # stays one caption line, cut at the end, and is read out whole.
    pg = await open_desktop(browser, base, "data=worst&lang=zh", height=TALL)
    await still(pg)
    caption = row(pg, "d:cloud")
    for key in ("d:studio", "d:lab", "d:home", "d:cloud", "d:gpu", "d:pi", "d:edge"):
        await pg.evaluate(f"{ST}.setExpanded('{key}', false)")
    await still(pg)
    assert await keys(pg, "d:") == ["d:studio", "d:lab", "d:home", "d:cloud", "d:gpu", "d:pi", "d:edge"]
    box = await caption.bounding_box()
    assert box["height"] == 30 and await caption.get_attribute("aria-label") == "云上的预发布测试环境（只在发版前一周打开），已收起"
    assert await caption.locator(".truncate").evaluate("(e) => e.scrollWidth > e.clientWidth")
    assert not pg.errors, pg.errors
    await pg.close()


CASES = {
    "D33": ("one list: domain caption with a thin rule, hardware-marked devices and repositories share size, weight and height, the primary checkout merged as “harbor · main”, worktrees with a branch glyph in the folder's column, every session one deeper", outline),
    "D60": ("every joined domain in one list in join order, no ⌃⌘ switching, no caption with one domain, opening a session from another domain keeps the list whole, the rail's dot counts every domain", domains),
    "D111": ("same-name clones on one device split into two repositories, the second's New Session pointing at the second project", desktop_identity),
    "D112": ("the imported empty folder notes sits among its device's repositories, starts a session from its row and is found by name", desktop_empty),
    "D114": ("dragging a repository lifts its whole visible block, siblings of the same device slide by it, Esc and the device's bounds hold it, folded stays folded, saved on this client only", desktop_order),
    "D116": ("domains, devices, repositories and worktrees fold on their own without requests, search unfolds and folds back, opening a session reveals it", desktop_fold),
    "D118": ("near the list's top and bottom edges a lifted block scrolls the list, one release one move", desktop_edges),
    "D119": ("the screen reader's Move Up / Move Down and ⌥↑ ⌥↓ step one slot, announced, sliding fast and still with Reduce Motion", desktop_moves),
    "D120": ("← folds then climbs, → unfolds then steps in, Return toggles, Tab leaves the list", desktop_fold_keys),
    "D207": ("domains, devices, branches with the primary checkout, and sessions reorder among their siblings and persist", levels),
    "D208": ("pinning puts a repository under Pinned with its domain and device, hidden where it was, devices emptied by pins leave, unpinning restores the slot", pins),
    "D209b": ("closing a shared terminal sends one close and archives both the agent and shell", close_shared_terminal),
    "D209a": ("the session list opens and closes terminals, hides a shared shell only while its agent runs and searches the archive", terminals),
    "D209": ("repository and worktree menus drop the caption and New Session Here, keeping Open Terminal Here; whole-row hover shows the place hint", menus),
}
