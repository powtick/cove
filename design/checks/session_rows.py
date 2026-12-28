"""What the session list leaves to a press (components §1, §3): one repository at a time, “N more”, the sessions another
sent out, the ones in topics, and which device a scrolled list is at; and the folds of a topic's tree (topics §2)."""

from harness import ST, open_desktop, still

TOPICS = "data=topics&module=sessions"
# Tall enough for every row of the sample to be drawn (the list is virtual).
TALL = 1500
KEYS = "[...document.querySelectorAll('#session-tree [data-row-key]')].map((e) => e.dataset.rowKey)"
FILTER = "[data-repo-filter] button[aria-haspopup=menu]"
MENU = "[...document.querySelectorAll('[role=menu] [role=menuitem]')].map((e) => [e.textContent.trim(), !!e.querySelector('.lucide-check'), e.querySelector('.dot')?.dataset.attention ?? null])"
HITS = "[...document.querySelectorAll('[id^=menu-hit-]')].map((e) => e.textContent)"
REQUESTS = "window.coveDebug.log().length"
# One icon (14) and the gap after it (8).
STEP = 22
SHOWN = f"[{ST}.module, {ST}.detail.id]"


def row(pg, key):
    return pg.locator(f"#session-tree [data-row-key='{key}']")


async def opened(browser, base, query=TOPICS, height=TALL):
    pg = await open_desktop(browser, base, query, height=height)
    pg.set_default_timeout(5000)
    await still(pg)
    return pg


async def choose(pg, name):
    await pg.click(FILTER)
    await pg.get_by_role("menuitem", name=name, exact=True).first.click()
    await still(pg)


async def one_repo(browser, base):
    pg = await opened(browser, base)
    try:
        button = pg.locator(FILTER)
        whole = await pg.evaluate(KEYS)
        assert await button.get_attribute("aria-label") == "仓库，所有仓库"
        assert await button.locator(".dot").count() == 0, "with all of them listed each says its own"
        await button.click()
        await still(pg)
        assert await pg.evaluate(MENU) == [
            ["所有仓库", True, None], ["harbor", False, "needs_you"], ["lantern", False, "needs_you"], ["harbor", False, "error"], ["notes", False, None],
            ["tidepool", False, "needs_you"], ["fieldnotes", False, "needs_you"], ["beacon", False, None],
        ], await pg.evaluate(MENU)
        assert await pg.locator("[role=menu] input").evaluate("(e) => !!e.closest('.sr-only')"), "a short list has no search field until something is typed"

        # Typing finds by the repository, its domain and its device.
        await pg.keyboard.type("macbook")
        assert await pg.evaluate(HITS) == ["lantern工坊 · MacBook Pro", "harbor工坊 · MacBook Pro", "notes工坊 · MacBook Pro"], await pg.evaluate(HITS)
        await pg.keyboard.press("Escape")
        assert not await pg.evaluate(HITS) and await pg.get_by_role("menu").count() == 1, "Esc clears the search first"
        await pg.keyboard.type("field")
        await pg.keyboard.press("Enter")
        await pg.get_by_role("menu").wait_for(state="detached")
        await still(pg)

        # One repository: its device, then all it has, every branch with its own row.
        assert await pg.evaluate(KEYS) == ["n:build-01", "b:build-01/fieldnotes/main", "s:s12", "b:build-01/fieldnotes/docs/getting-started", "s:s13"]
        assert (await button.inner_text()).strip() == "fieldnotes"
        assert await button.get_attribute("aria-label") == "仓库，fieldnotes，待处理"
        assert await button.locator(".dot[data-attention=needs_you]").count() == 1, "another repository needs the user"
        assert await pg.evaluate(SHOWN) == ["sessions", "s15"], "the session on screen stays"

        # New Session starts there; the search looks in every repository.
        await pg.evaluate(f"{ST}.newSession(null)")
        await still(pg)
        assert await pg.locator("main [data-target-row] button").all_text_contents() == ["build-01", "fieldnotes"]
        assert await pg.evaluate(f"{ST}.domain") == "lab"
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery('harbor')")
        await still(pg)
        assert "g:mini/harbor" in await pg.evaluate(KEYS)
        await pg.evaluate(f"{ST}.setSearchOpen(false)")
        await still(pg)
        assert (await pg.evaluate(KEYS))[0] == "n:build-01", "closing the search goes back to the repository"

        # Only what is elsewhere counts for its dot: with every other repository quiet it has none.
        for sid in await pg.evaluate(f"{ST}.snap.sessions.filter((s) => s.repo !== 'fieldnotes').map((s) => s.id)"):
            await pg.evaluate(f"window.coveDebug.simulate('{sid}', 'running')")
        await still(pg)
        assert await button.locator(".dot").count() == 0 and await button.get_attribute("aria-label") == "仓库，fieldnotes"

        await pg.locator("[data-repo-filter]").get_by_role("button", name="所有仓库").click()
        await still(pg)
        # s15 left the screen, so it is folded under the one that sent it out.
        assert await pg.evaluate(KEYS) == [k for k in whole if k != "s:s15"]
        # The domain filter hiding the picked repository ends the pick.
        await choose(pg, "beacon")
        assert (await pg.evaluate(KEYS))[0] == "n:win-pc"
        await pg.evaluate(f"{ST}.setScope('studio')")
        await still(pg)
        assert await pg.evaluate(f"{ST}.repo") is None and (await pg.evaluate(KEYS))[0] == "n:mini"
        assert not pg.errors, pg.errors
    finally:
        await pg.close()

    # A single repository has nothing to pick: a line closes the buttons off from the rows under them.
    pg = await opened(browser, base, "")
    try:
        rule = "#root hr[data-tree-rule]"
        assert await pg.locator(rule).count() == 0
        await pg.evaluate("""async () => {
          const { useStore } = await import('/src/store.ts');
          const only = (x) => x.machine === 'win-pc';
          useStore.setState(({ snap }) => ({ snap: { ...snap, sessions: snap.sessions.filter(only), archived: [], worktrees: snap.worktrees.filter(only), projects: (snap.projects ?? []).filter(only) } }));
        }""")
        await still(pg)
        assert await pg.locator(FILTER).count() == 0 and round((await pg.locator(rule).bounding_box())["height"]) == 1
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def left_out(browser, base):
    pg = await opened(browser, base, "data=worst", 3000)
    try:
        key = "m3/a"
        more = row(pg, f"more:{key}")
        listed = await pg.evaluate(KEYS)
        all_there = await pg.evaluate(f"{ST}.snap.sessions.filter((s) => s.machine === 'm3' && s.repo === 'a').map((s) => s.id)")
        inside = [k for k in listed[listed.index(f"g:{key}") : listed.index(f"more:{key}")] if k.startswith("s:")]
        count = int((await more.inner_text()).split()[1])
        assert len(inside) + count == len(all_there) and count > 1, (inside, count, len(all_there))
        # Nothing that is going on is left out.
        busy = await pg.evaluate(f"{ST}.snap.sessions.filter((s) => s.machine === 'm3' && s.repo === 'a' && ['running', 'asking', 'error'].includes(s.state)).map((s) => `s:${{s.id}}`)")
        assert set(busy) <= set(inside), (busy, inside)
        # A long list of repositories shows its search field at once.
        await pg.click(FILTER)
        await still(pg)
        assert await pg.locator("[role=menu] input").evaluate("(e) => !e.closest('.sr-only')")
        await pg.keyboard.press("Escape")
        await pg.get_by_role("menu").wait_for(state="detached")

        await more.click()
        await still(pg)
        assert await pg.evaluate(f"{ST}.repo") == key and await pg.evaluate(REQUESTS) == 0
        shown = {k for k in await pg.evaluate(KEYS) if k.startswith("s:")}
        assert shown == {f"s:{x}" for x in all_there}, "all it has"
        assert await pg.locator("#session-tree [data-row-key^='more:']").count() == 0
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def sent_out(browser, base):
    pg = await opened(browser, base)
    try:
        # Opening the window on a session another sent out unfolds its sender; the rest stay folded.
        assert await pg.evaluate(SHOWN) == ["sessions", "s15"]
        s03, s12 = row(pg, "s:s03"), row(pg, "s:s12")
        assert await s03.get_attribute("aria-expanded") == "true" and await row(pg, "s:s15").get_attribute("aria-level") == "4"
        left = "(e) => Math.round(e.querySelector('.mark').getBoundingClientRect().left)"
        under, sender = await row(pg, "s:s15").evaluate(left), await s03.evaluate(left)
        assert under - sender == STEP, (under, sender)
        assert await s12.get_attribute("aria-expanded") == "false" and await row(pg, "s:s14").count() == 0
        chip = s12.locator("[data-sent-out]")
        assert await chip.inner_text() == "1" and await chip.locator(".dot[data-attention=needs_you]").count() == 1, "folded, it says one of them waits"
        assert await chip.get_attribute("aria-label") == "派出去 1 个，待处理", await chip.get_attribute("aria-label")

        # The number folds and unfolds without opening the session.
        await chip.click()
        await still(pg)
        assert await row(pg, "s:s14").is_visible() and await pg.evaluate(SHOWN) == ["sessions", "s15"]
        assert await chip.locator(".dot").count() == 0, "open, each says its own"
        await chip.click()
        await still(pg)
        assert await row(pg, "s:s14").count() == 0

        # ← and → on its row, as on every other that folds.
        tree = pg.get_by_role("tree")
        await tree.focus()
        await pg.evaluate(f"{ST}.setCursor('s:s12')")
        await pg.keyboard.press("ArrowRight")
        await still(pg)
        assert await row(pg, "s:s14").is_visible()
        await pg.keyboard.press("ArrowRight")
        assert await tree.locator("[data-cursor]").get_attribute("data-row-key") == "s:s14"
        await pg.keyboard.press("ArrowLeft")
        await pg.keyboard.press("ArrowLeft")
        await still(pg)
        assert await row(pg, "s:s14").count() == 0 and await s12.get_attribute("aria-expanded") == "false"

        # Opened from a notification, its way there unfolds.
        await pg.evaluate("window.coveDebug.notify('s14')")
        await pg.locator(".w-notice").click()
        await still(pg)
        assert await row(pg, "s:s14").get_attribute("aria-selected") == "true"
        # A session under another is not reordered: it stays where it was sent out.
        assert await pg.locator("#session-tree [role=none]:has([data-row-key='s:s14']) fieldset").count() == 0
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def in_topics(browser, base):
    pg = await opened(browser, base)
    try:
        head = row(pg, "topics")
        assert (await pg.evaluate(KEYS))[-1] == "topics" and await head.get_attribute("aria-expanded") == "false"
        assert (await head.inner_text()).split() == ["话题里的会话", "11"]
        assert await head.locator(".dot[data-attention=needs_you]").count() == 1
        await head.click()
        await still(pg)
        listed = await pg.evaluate(KEYS)
        under = listed[listed.index("topics") + 1 :]
        assert under == ["s:m01", "s:s04", "s:s05", "s:s01", "s:r01", "s:s06", "s:m02", "s:s07", "s:s11", "s:s08", "s:s10"], under
        assert await head.locator(".dot").count() == 0
        assert (await row(pg, "s:s04").locator(".row-note").inner_text()) == "账单导出"
        # From here a session opens alone on this page, not in its topic.
        await row(pg, "s:s01").click()
        await still(pg)
        assert await pg.evaluate(SHOWN) == ["sessions", "s01"]
        assert await pg.locator("[data-pane]").count() == 1 and await row(pg, "s:s01").get_attribute("aria-selected") == "true"
        # The row stays open with a session of its own on screen, and folds like any other.
        await head.click()
        await still(pg)
        assert (await pg.evaluate(KEYS))[-1] == "topics"
        # A search finds it where it works, with its topic's name.
        title = await pg.evaluate(f"{ST}.snap.sessions.find((s) => s.id === 's01').title")
        await pg.evaluate(f"{ST}.setSearchOpen(true); {ST}.setQuery({title!r})")
        await still(pg)
        found = await pg.evaluate(KEYS)
        assert "s:s01" in found and "topics" not in found and found[0] == "n:mini", found
        assert (await row(pg, "s:s01").locator(".row-note").inner_text()) == "账单导出"
        await pg.evaluate(f"{ST}.setSearchOpen(false)")
        await still(pg)

        # One repository's: only those of its sessions that are in topics.
        await pg.evaluate(f"{ST}.setRepo('mbp/lantern')")
        await still(pg)
        assert await pg.evaluate(KEYS) == ["n:mbp", "topics"]
        await pg.evaluate(f"{ST}.setExpanded('topics', true)")
        await still(pg)
        repos = await pg.evaluate(f"{KEYS}.filter((k) => k.startsWith('s:')).map((k) => {{ const s = {ST}.snap.sessions.find((x) => `s:${{x.id}}` === k); return `${{s.machine}}/${{s.repo}}`; }})")
        assert repos and set(repos) == {"mbp/lantern"}, repos
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def place_now(browser, base):
    pg = await opened(browser, base, "", 620)
    try:
        now = pg.locator("[data-place-now]")
        scroll = "(y) => { document.getElementById('session-tree').scrollTop = y; }"
        assert await now.count() == 0, "at the top the device's own row says it"
        await pg.evaluate(scroll, 100)
        await still(pg)
        assert await now.get_attribute("data-place-now") == "n:mini" and (await now.inner_text()).split() == ["工", "Mac", "mini"]
        tree = await pg.locator("#session-tree").bounding_box()
        box = await now.bounding_box()
        assert round(box["y"]) == round(tree["y"]) and box["x"] + box["width"] < tree["x"] + tree["width"], (box, tree)
        # The next device's row pushes it out, then takes its place.
        y = await pg.evaluate("(document.querySelector('[data-row-key=\"n:mbp\"]').getBoundingClientRect().top - document.getElementById('session-tree').getBoundingClientRect().top) + 100")
        await pg.evaluate(scroll, y - 14)
        await still(pg)
        assert await now.get_attribute("data-place-now") == "n:mini"
        pushed, next_row = await now.bounding_box(), await row(pg, "n:mbp").bounding_box()
        assert pushed["y"] < tree["y"] and round(pushed["y"] + pushed["height"]) <= round(next_row["y"]), (pushed, next_row)
        await pg.evaluate(scroll, y + 4)
        await still(pg)
        assert await now.get_attribute("data-place-now") == "n:mbp"
        # Pressing it goes back to the device's own row.
        await now.click()
        await still(pg)
        assert await now.count() == 0 or await now.get_attribute("data-place-now") != "n:mbp"
        assert await row(pg, "n:mbp").is_visible()
        # A row the keyboard goes to is not under it.
        await pg.evaluate("document.getElementById('session-tree').scrollTop = 1e6")
        await still(pg)
        await pg.get_by_role("tree").focus()
        await pg.evaluate(f"{ST}.setCursor('g:mbp/harbor')")
        await pg.keyboard.press("ArrowUp")
        await still(pg)
        cursor, line = await pg.locator("#session-tree [data-cursor]").bounding_box(), await now.bounding_box()
        assert line is None or cursor["y"] >= line["y"] + line["height"] - 1, (cursor, line)
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def tree_folds(browser, base):
    pg = await opened(browser, base, "data=topics&module=topics", 900)
    try:
        listed = "[...document.querySelectorAll('.topic-tree [data-session]')].map((e) => e.dataset.session)"
        s04 = pg.locator(".topic-tree [data-session=s04]")
        chip = s04.locator("[data-sent-out]")
        assert await pg.evaluate(listed) == ["m01", "s04", "s05", "r01", "s01"]
        assert await pg.locator(".topic-tree [data-session=m01] [data-sent-out]").count() == 0, "the main session's are the topic"
        await pg.mouse.move(900, 500)
        assert not await chip.is_visible(), "open, the number comes with the pointer"
        await s04.hover()
        await chip.click()
        await still(pg)
        assert await pg.evaluate(listed) == ["m01", "s04", "s01"]
        await pg.mouse.move(900, 500)
        await still(pg)
        assert await chip.is_visible() and await chip.inner_text() == "2" and await chip.locator(".dot[data-attention=error]").count() == 1
        assert await pg.locator("[data-pane]").count() == 1, "folding opens nothing"

        # → opens them again, ← folds them.
        await s04.locator("[data-row]").focus()
        await pg.keyboard.press("ArrowRight")
        await still(pg)
        assert await pg.evaluate(listed) == ["m01", "s04", "s05", "r01", "s01"]
        await pg.keyboard.press("ArrowLeft")
        await still(pg)
        assert await pg.evaluate(listed) == ["m01", "s04", "s01"]
        # Opening one of them, from anywhere, unfolds its way there.
        await pg.evaluate(f"{ST}.openBeside('s05')")
        await still(pg)
        assert await pg.evaluate(listed) == ["m01", "s04", "s05", "r01", "s01"]
        assert await pg.locator(".topic-tree [data-session=s05] [aria-current=true]").count() == 1
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


CASES = {
    "D260": ("the list narrows to one repository, found by name or device, with a dot while another needs the user; New Session starts there; with a single repository a line takes its place", one_repo),
    "D261": ("a repository lists its last opened and whatever is going on; “N more” opens the list on it alone, with everything", left_out),
    "D262": ("a session another sent out sits under it, folded behind a number with the dot of one that waits; opening it unfolds its way", sent_out),
    "D263": ("sessions in topics are one last row with their topic's name; opened from there they are alone; a search finds them where they work", in_topics),
    "D264": ("a scrolled list keeps its device's name over the rows, pushed out by the next, and clear of the keyboard's row", place_now),
    "D265": ("in a topic's tree the sessions one sent out fold behind their number and dot, by pointer and ← →, and unfold when one is opened", tree_folds),
}
