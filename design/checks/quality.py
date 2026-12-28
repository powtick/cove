"""Quality regressions of the desktop (settled by the 2026-12-10 UI review, design/states.md, foundations §Type “Conversation body”, §Materials and elevation).

All positive assertions: they check the result looks right, not merely that nothing is broken. regress.py runs them after its own checks,
sharing its ok() and server; running alone works too: python3 design/checks/quality.py.
"""

import asyncio
import json
import re
import sys

from harness import ROOT, open_desktop, desktop_server, settled, still
from playwright.async_api import async_playwright

# The last reply of s04 is the Markdown showcase (design/fixtures/README.md): what it turned into.
MD_SHOWCASE = """((root) => { try {
  const md = [...root.querySelectorAll('.md')].at(-1);
  if (!md) return null;
  const size = (sel) => { const e = md.querySelector(sel); return e ? Math.round(parseFloat(getComputedStyle(e).fontSize)) : null; };
  const text = md.innerText;
  const code = [...md.querySelectorAll('.code-block')];
  const tables = [...md.querySelectorAll('table')];
  const nested = md.querySelector('ol ol');
  return {
    literal: /\\*\\*|^\\s*[|>]/m.test(text) || /\\]\\(|^#+\\s/m.test(text),
    headings: [size('h1'), size('h2'), size('h3')],
    body: getComputedStyle(md.querySelector('p')).fontSize + '/' + getComputedStyle(md.querySelector('p')).lineHeight,
    tables: tables.map((t) => [t.querySelectorAll('th').length, t.querySelectorAll('tbody tr').length]),
    tasks: [...md.querySelectorAll('input.md-task')].map((b) => String(b.checked)),
    quote: !!md.querySelector('blockquote strong'),
    nested: nested ? getComputedStyle(nested).listStyleType : null,
    code: code.map((c) => ({ lang: c.dataset.lang ?? '', colored: c.querySelectorAll('pre span[style*="--shiki"]').length > 20 || c.querySelectorAll('pre span[style]').length > 20, copy: !!c.querySelector('.code-head button') })),
    files: [...md.querySelectorAll('a[data-file]')].map((f) => f.textContent.trim()),
    inlineFiles: [...md.querySelectorAll('a[data-file]')].every((f) =>
      f.textContent.trim() === f.dataset.file && getComputedStyle(f).textDecorationLine === 'underline' && !f.querySelector('img,svg')),
    image: (() => { const i = md.querySelector('img'); return i ? i.naturalWidth > 0 : false; })(),
    link: md.querySelector('a[href^="https://"]')?.textContent ?? null,
    hr: md.querySelectorAll('hr').length,
  };
} catch (e) { return { error: String(e) }; } })"""

# Code highlighting arrives after the grammar loads: wait for the condition, not for time.
HIGHLIGHTED = """(root) => [...root.querySelectorAll('.md .code-block[data-lang] pre span[style]')].length > 20"""


# The box folded while nothing can be sent: its height against `composer-line`, the sentence and “Retry” against
# its middle, and whether the sentence fits (not cut).
STRIP = """(box) => { const el = document.querySelector(box); if (!el) return null; const ta = el.querySelector('textarea');
  const mid = (r) => (r.top + r.bottom) / 2; const b = el.getBoundingClientRect();
  const retry = [...el.querySelectorAll('button')].find((x) => x.textContent.trim() === '重试');
  return { h: Math.round(b.height), line: Math.round(parseFloat(getComputedStyle(el).getPropertyValue('--spacing-composer-line'))),
    text: Math.abs(mid(ta.getBoundingClientRect()) - mid(b)), cut: ta.scrollHeight > ta.clientHeight + 1,
    retry: retry ? Math.abs(mid(retry.getBoundingClientRect()) - mid(b)) : null }; }"""


async def until(pg, js: str, timeout: int = 10_000) -> bool:
    """Waits for a condition on the page; False (not an exception) when it never holds, so the check reports FAIL."""
    try:
        await pg.wait_for_function(js, timeout=timeout)
        return True
    except Exception:
        return False


def showcase_ok(m, sizes, body):
    return (
        m is not None
        and "error" not in m
        and not m["literal"]
        and m["headings"] == sizes
        and m["body"] == body
        and m["tables"] == [[4, 3], [11, 3]]
        and m["tasks"] == ["true", "true", "false", "false"]
        and m["quote"]
        and m["nested"] == "lower-alpha"
        and [c["lang"] for c in m["code"]] == ["ts", ""]
        and m["code"][0]["colored"]
        and not m["code"][1]["colored"]
        and all(c["copy"] for c in m["code"])
        and {"src/export/csv.ts", "src/export/cursor.ts", "test/export.test.ts", "docs/export.md"} <= set(m["files"])
        and m["inlineFiles"]
        and m["image"]
        and m["link"] == "Keyset Pagination"
        and m["hr"] == 1
    )


async def desktop(browser, base: str, ok) -> None:
    pg = await open_desktop(browser, base)
    st = "window.coveDebug.state()"

    # Q1 conversation body set like t3code, Markdown through an existing library (foundations §Type “Conversation body”): s04's summary is raw Markdown,
    # drawn as headings 20/18/16, body 15/25, two tables (narrow 4 columns, wide 11), a task list with two checked and two unchecked, quotes, a nested ordered list switching to letters,
    # a ts code block highlighted with copy, one without a language with copy only, file paths as underlined text, images as thumbnails, links as body text; the screen holds no literal ** | > ](
    await pg.evaluate(f"{st}.openSession('s04')")
    await settled(pg)
    await until(pg, f"({HIGHLIGHTED})(document)")
    m = await pg.evaluate(f"{MD_SHOWCASE}(document.querySelector('main'))")
    ok("Q1 desktop Markdown: headings 20/18/16, body 15/25, tables, tasks, quotes, nested lists, highlighted code with copy, inline file links, images, no literal markup on screen", showcase_ok(m, [20, 18, 16], "15px/25px"), m)

    # Q2 a wide table scrolls horizontally with numbers not wrapping: the 11-column table is wider than the body with a fade at the right; the narrow table doesn't scroll
    tables = await pg.evaluate(
        """[...document.querySelectorAll('main .md-table')].slice(-2).map((t) => ({ scrolls: t.scrollWidth > t.clientWidth, more: t.hasAttribute('data-more'),
             wrapped: [...t.querySelectorAll('td')].some((c) => c.getBoundingClientRect().height > parseFloat(getComputedStyle(c).lineHeight) * 1.5 + 12) }))"""
    )
    ok("Q2 desktop tables: the narrow table fits and doesn't scroll; the 11-column wide table scrolls horizontally with a right fade and cells not wrapping", tables == [{"scrolls": False, "more": False, "wrapped": False}, {"scrolls": True, "more": True, "wrapped": False}], tables)
    await pg.close()
    await desktop_screens(browser, base, ok)


# The desktop conversation's edges: the title bar (clear, or a hair edge over the window's color and a blur),
# the fades the scroller's mask draws at its top and bottom (px; 0 is none), the jump button, and the
# session list's bottom fade.
DESK_EDGES = """(() => {
  const main = document.querySelector('main');
  const sc = main.querySelector('.conversation-scroll');
  const bar = getComputedStyle(main.querySelector(':scope > .title-bar'));
  const fades = (e) => { const m = getComputedStyle(e).maskImage; return { top: Number(m.match(/rgb\\(0, 0, 0\\) (\\d+)px/)?.[1] ?? -1), bottom: Number(m.match(/calc\\(100% - (\\d+)px\\)/)?.[1] ?? 0) }; };
  const jump = main.querySelector('[data-jump]');
  return {
    scrolled: main.hasAttribute('data-scrolled'), edge: Number(bar.borderBottomColor.match(/[\\d.]+/g)[3] ?? 1), glass: bar.backdropFilter.includes('blur'),
    fade: fades(sc), jump: jump ? Math.round(jump.getBoundingClientRect().width) : 0, tree: fades(document.querySelector('.tree-scroll')).bottom,
  };
})()"""

DESK_SCROLL = """(where) => { const sc = document.querySelector('main .conversation-scroll');
  sc.scrollTop = where === 'top' ? 0 : where === 'mid' ? sc.scrollHeight / 2 : sc.scrollHeight; sc.dispatchEvent(new Event('scroll')); }"""

# A token's value as the browser resolves it (a shadow, a length).
DESK_TOKEN = """([prop, value]) => { const e = document.createElement('div'); e.style[prop] = value; document.body.append(e); const v = getComputedStyle(e)[prop]; e.remove(); return v; }"""

# text3 over surface (WCAG contrast, text3 blended if it has alpha), and the darkest alpha among the dark
# layers of the shadows the composer, an open menu and an open dialog actually wear (a white inset is not a shadow).
DESK_TONES = """(() => {
  const rgb = (v) => { const s = document.createElement('span'); s.style.color = `var(${v})`; document.body.append(s); const c = getComputedStyle(s).color.match(/[\\d.]+/g).map(Number); s.remove(); return c; };
  const lum = ([r, g, b]) => [r, g, b].map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
  const surface = rgb('--color-surface'); const t3 = rgb('--color-text3'); const a = t3[3] ?? 1;
  const text = t3.slice(0, 3).map((x, i) => x * a + surface[i] * (1 - a));
  const [hi, lo] = [lum(text), lum(surface)].sort((x, y) => y - x);
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
})()"""

# The rendered element, with every ancestor background and opacity composited in sRGB.
# Compare the final 8-bit colors without rounding the ratio up to the threshold.
COMPOSITED_COLORS = r"""
  const rgba = s => s.match(/[\d.]+/g).map(Number);
  const over = ([r,g,b,a=1], [x,y,z,d=1]) => {
    const f = a + d*(1-a);
    return f ? [[r,x],[g,y],[b,z]].map(([p,q]) => (p*a + q*d*(1-a)) / f).concat(f) : [0,0,0,0];
  };
  const pixel = (el, text) => {
    let color = text ? rgba(getComputedStyle(el).color) : [0,0,0,0];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      // These rows paint the inset press layer over both the label and its background.
      if (e.matches('.m-task, .file-entry')) {
        const fill = getComputedStyle(e, '::after');
        if (fill.content !== 'none' && fill.display !== 'none' && fill.visibility === 'visible') {
          const [r,g,b,a=1] = rgba(fill.backgroundColor);
          color = over([r,g,b,a * Number(fill.opacity)], color);
        }
      }
      color = over(color, rgba(s.backgroundColor));
      color[3] *= Number(s.opacity);
    }
    if (color[3] !== 1) throw Error('missing opaque background');
    return color.slice(0,3).map(Math.round);
  };
  const lum = c => c.map(x => x/255).map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4)
    .reduce((s,v,i) => s + v * [0.2126,0.7152,0.0722][i], 0);
  const ratio = el => {
    const [lo,hi] = [lum(pixel(el,false)),lum(pixel(el,true))].sort((x,y) => x-y);
    return (hi+0.05)/(lo+0.05);
  };
  const token = name => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--color-' + name + ')';
    row.append(probe);
    const rgb = getComputedStyle(probe).color;
    probe.remove();
    return rgb;
  };
"""

TEXT_CONTRAST = "(row, name) => {" + COMPOSITED_COLORS + """
  return { ratio: ratio(row), bg: pixel(row, false), ink: getComputedStyle(row).color, expected: token(name) };
}"""

ROW_CONTRAST = "row => {" + COMPOSITED_COLORS + """
  const title = row.querySelector('.truncate');
  return {title: ratio(title), selected: row.getAttribute('aria-selected') === 'true',
    primary: getComputedStyle(title).color === token('text'), bg: pixel(title,false), ink: pixel(title,true)};
}"""

DESK_SHADOW = """(sel) => { const e = document.querySelector(sel); if (!e) return null;
  const dark = [...getComputedStyle(e).boxShadow.matchAll(/rgba\\((\\d+),\\s*(\\d+),\\s*(\\d+),\\s*([\\d.]+)\\)/g)].filter((m) => !(m[1] === '255' && m[2] === '255' && m[3] === '255')).map((m) => Number(m[4]));
  return dark.length ? Math.max(...dark) : null; }"""

DESK_PLACEHOLDERS = "() => [...document.querySelectorAll('[placeholder]')].filter((e) => e.offsetParent !== null).map((e) => e.getAttribute('placeholder'))"

# How many times the window says a sentence: its text plus its placeholders.
DESK_SAID = """(s) => { const text = document.body.innerText + '\\n' + [...document.querySelectorAll('[placeholder]')].map((e) => e.getAttribute('placeholder')).join('\\n');
  return text.split(s).length - 1; }"""

# The running animations on the working line (shimmer only, no leading dot) and on a running mark in the session list, as durations.
DESK_MOTION = """(() => { const run = (sel) => { const e = document.querySelector(sel); return e ? e.getAnimations().map((a) => Math.round(a.effect.getComputedTiming().duration)) : null; };
  return { shimmer: run('main [data-working] .shimmer'), workingDot: document.querySelectorAll('main [data-working] .dot').length, spin: run('.tree-scroll .dot[data-attention=working]') }; })()"""

# The open menu: its max height against min(menu-max, 50vh), whether it scrolls inside, and its distance from the window's edges.
DESK_MENU = """(() => { const m = document.querySelector('.menu-popup'); if (!m) return null; const s = getComputedStyle(m); const r = m.getBoundingClientRect();
  const scroller = m.querySelector('.menu-scroll');
  const cap = Math.min(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--spacing-menu-max')), innerHeight / 2);
  return { max: parseFloat(s.maxHeight), cap, scrolls: ['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight, fits: r.height <= cap + 0.5,
    edge: Math.round(Math.min(r.top, r.left, innerWidth - r.right, innerHeight - r.bottom)) }; })()"""


async def desktop_screens(browser, base: str, ok) -> None:
    """The desktop's conversation, bottom area, errors, floating layers, connection and motion (2026-12-10 overhaul, design/states.md)."""
    st = "window.coveDebug.state()"
    zh = json.loads((ROOT / "design/strings/zh.json").read_text())
    tokens = json.loads((ROOT / "design/tokens/tokens.json").read_text())
    size = tokens["size"]["desktop"]

    # Q3 scroll edges (foundations §Materials and elevation, components §5–§6): at the top the title bar has no bottom edge, no blur, and the top edge doesn't fade;
    # after scrolling the title bar gets a hair bottom edge with win at 85% plus blur, the top edge fades out below the title bar, the bottom edge fades while more content follows, and the 32 back-to-bottom button appears;
    # at the bottom the bottom edge doesn't fade and the button folds. When the session list doesn't fit, its bottom edge fades fade-list
    pg = await open_desktop(browser, base, "theme=light", height=560)
    await pg.evaluate(f"{st}.openSession('s04')")
    await still(pg)
    await pg.evaluate(DESK_SCROLL, "end")
    await still(pg)
    end = await pg.evaluate(DESK_EDGES)
    await pg.evaluate(DESK_SCROLL, "top")
    await still(pg)
    top = await pg.evaluate(DESK_EDGES)
    await pg.evaluate(DESK_SCROLL, "mid")
    await still(pg)
    mid = await pg.evaluate(DESK_EDGES)
    await pg.close()
    fade, bar = size["fade"], size["bar"]
    ok(
        "Q3 desktop scroll edges: at the top the title bar has no bottom edge, no blur, no fade; after scrolling the bottom edge blurs and the top edge fades out below the title bar, the bottom edge fades while more follows and the 32 back-to-bottom button appears; at the bottom no fade, the button folds; the session list's bottom edge fades 16",
        not top["scrolled"] and top["edge"] == 0 and not top["glass"] and top["fade"] == {"top": 0, "bottom": fade}
        and mid["scrolled"] and mid["edge"] > 0 and mid["glass"] and mid["fade"] == {"top": bar + fade, "bottom": fade} and mid["jump"] == size["jump"]
        and end["scrolled"] and end["fade"]["bottom"] == 0 and end["jump"] == 0
        and top["tree"] == size["fade-list"],
        (top, mid, end),
    )

    # Q4 bottom area (components §7–§8): the card and the composer are each a surface block, only the focused one carrying a shadow, the card with the ask corner radius and the composer with the composer radius;
    # the two 8 apart; with a card the composer doesn't fold, keeping the height of an ordinary one-line draft (padding above and below + one line + the pill row)
    blocks = {}
    pg = await open_desktop(browser, base, "theme=light")
    dock = await pg.evaluate(DESK_TOKEN, ["boxShadow", "var(--shadow-dock)"])
    flat = await pg.evaluate(DESK_TOKEN, ["boxShadow", "var(--shadow-dock-rest)"])
    rest = await pg.evaluate("(() => { const v = (n) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(n)); return v('--spacing') * 4 + v('--text-chat--line-height') + v('--spacing-hit'); })()")
    for sid in ("s04", "s10"):
        await pg.evaluate(f"{st}.openSession('{sid}')")
        await still(pg)
        await pg.evaluate("document.activeElement?.blur()")
        await settled(pg)
        blocks[sid] = await pg.evaluate(
            "(shadows) => [...document.querySelectorAll('main .bottom-area :is(.ask-card, .composer-block)')].map((b, i) => { const s = getComputedStyle(b);"
            " const shadow = s.boxShadow.replaceAll('rgba(0, 0, 0, 0) 0px 0px 0px 0px, ', ''); const r = b.getBoundingClientRect();"
            " return [b.classList.contains('ask-card') ? 'card' : 'box', shadow === shadows[i], s.borderTopLeftRadius, Math.round(r.height), Math.round(r.top), Math.round(r.bottom)]; })",
            [dock, flat],
        )
    await pg.close()
    radius = {"card": f"{tokens['radius']['ask']}px", "box": f"{tokens['radius']['composer']}px"}
    pair = blocks["s10"]
    ok(
        "Q4 desktop bottom area: with no focus only the card casts a shadow, a lone composer uses dock, ask / composer corner radii, 8 between; with a card the composer doesn't fold (an ordinary one-line height)",
        all(b[1] and b[2] == radius[b[0]] for v in blocks.values() for b in v)
        and [[b[0] for b in v] for v in blocks.values()] == [["box"], ["card", "box"]]
        and pair[1][4] - pair[0][5] == tokens["space"]["unit"] and pair[1][3] == rest,
        (rest, blocks),
    )

    # Q5 type and shadows (foundations §Colors, §Materials and elevation): text3 on surface has contrast ≥ 4.5 in both themes; in light mode the shadows the composer, menus and confirmation dialogs
    # actually carry have their darkest layers at alpha ≤ 0.18
    contrast = {}
    for theme in ("dark", "light"):
        pg = await open_desktop(browser, base, f"theme={theme}")
        contrast[theme] = await pg.evaluate(DESK_TONES)
        if theme == "light":
            await pg.evaluate(f"{st}.openSession('s01')")
            await still(pg)
            shadows = {"composer": await pg.evaluate(DESK_SHADOW, "main .composer-block")}
            await pg.click(".tree-scroll [data-row-key^='s:']", button="right")
            await still(pg)
            shadows["menu"] = await pg.evaluate(DESK_SHADOW, ".menu-popup")
            await pg.keyboard.press("Escape")
            await still(pg)
            await pg.click("[data-row-key='g:mbp/notes']", button="right")
            await still(pg)
            await pg.get_by_role("menuitem", name="移除项目").click()
            await pg.locator("[data-confirm]").wait_for()
            await still(pg)
            shadows["dialog"] = await pg.evaluate(DESK_SHADOW, "[data-confirm]")
        await pg.close()
    ok(
        "Q5 desktop secondary text text3 on surface has contrast ≥ 4.5 in both themes; in light mode the composer, menu and confirmation dialog shadows' darkest layer is alpha ≤ 0.18",
        all(c >= 4.5 for c in contrast.values()) and None not in shadows.values() and all(a <= 0.18 for a in shadows.values()),
        (contrast, shadows),
    )

    # Q6 errors follow states §1: at the end of s05's conversation an error card with one sentence “Couldn't continue: …”, and since it's the last item it has “Resume session”, its text selectable;
    # the error code lives only in “Details”, which can be copied. s12's unsent bubble looks as usual, below it a red icon with the reason and resend, its context menu holding “Resend” and “Delete”.
    # Neither screen nor the offline device's session has any raw error code outside Details
    codes = fixture_codes() | {"agent_exited", "delivery_timeout", "ECONNREFUSED"}
    pg = await open_desktop(browser, base, "theme=dark")
    await pg.evaluate(f"{st}.openSession('s05')")
    await still(pg)
    card = await pg.evaluate(
        "(() => { const c = document.querySelector('main [data-error-card]'); if (!c) return null; const s = getComputedStyle(c);"
        " return { last: !c.parentElement.nextElementSibling || !c.parentElement.parentElement.nextElementSibling, text: c.querySelector('.text-chat')?.textContent ?? '',"
        " resume: [...c.querySelectorAll('button')].some((b) => b.textContent.trim() === '恢复会话'), select: s.userSelect === 'text' || s.webkitUserSelect === 'text' }; })()"
    )
    shown = await pg.evaluate("document.body.innerText")
    await pg.locator("main [data-error-card] button[aria-expanded]").click()
    await still(pg)
    detail = await pg.evaluate("(() => { const d = document.querySelector('main [data-error-detail]'); return d ? [d.textContent, !!d.querySelector('button')] : null; })()")
    await pg.evaluate(f"{st}.openSession('s12')")
    await still(pg)
    unsent = await pg.evaluate(
        "(() => { const m = [...document.querySelectorAll('main [data-unsent]')].at(-1); const b = m?.querySelector('.text-chat'); if (!b) return null;"
        " let opacity = 1; for (let p = b; p; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity);"
        " const failure = m.querySelector('[data-send-failure]'); const line = failure?.getBoundingClientRect(); const bubble = b.getBoundingClientRect();"
        " const icon = failure?.querySelector('.lucide-circle-alert'); const probe = document.createElement('span');"
        " probe.style.color = 'var(--color-err)'; m.append(probe); const red = getComputedStyle(probe).color; probe.remove();"
        " return { opacity, below: line?.top > bubble.bottom, aligned: Math.abs(line?.right - bubble.right) <= 1,"
        " red: !!icon && icon.checkVisibility() && getComputedStyle(icon).color === red && icon.ariaHidden === 'true',"
        " icons: m.querySelectorAll('.lucide-circle-alert').length, reason: failure?.querySelector('[role=status]')?.textContent, retry: failure?.querySelector('button')?.textContent }; })()"
    )
    shown += "\n" + await pg.evaluate("document.body.innerText")
    await pg.locator("main [data-unsent] .text-chat").last.click(button="right")
    await still(pg)
    acts = await pg.evaluate("[...document.querySelectorAll('[role=menuitem]')].map((e) => e.textContent.trim())")
    await pg.close()
    pg = await open_desktop(browser, base, "theme=dark&conn=machine")
    await pg.evaluate(f"{st}.openSession('s01')")
    await still(pg)
    shown += "\n" + await pg.evaluate("document.body.innerText")
    await pg.close()
    raw = sorted(c for c in codes if re.search(rf"\b{re.escape(c)}\b", shown))
    ok(
        "Q6 desktop errors: an error card at the conversation's end (one plain sentence, with Resume session when last), text selectable, the error code only in Details and copyable; an unsent bubble isn't faded, a red icon, reason and resend right-aligned below it, its context menu holding Resend and Delete; no raw error codes on these screens",
        card is not None and card["last"] and card["resume"] and card["select"] and re.match(pattern(zh["errors"]["agentExited"]), card["text"])
        and detail is not None and "agent_exited" in detail[0] and detail[1]
        and unsent == {"opacity": 1, "below": True, "aligned": True, "red": True, "icons": 1, "reason": zh["sendFailure"]["timeout"], "retry": "重发"} and {"重发", "删除"} <= set(acts)
        and not raw,
        (card, detail, unsent, acts, raw),
    )

    # Q7 menus (states §7): at most min(menu-max, 50vh), scrolling inside beyond that; at least menu-gap from the window edge
    menus = {}
    for height in (800, 240):
        pg = await open_desktop(browser, base, "theme=dark", height=height)
        await pg.evaluate(f"{st}.openSession('s01')")
        await still(pg)
        await pg.click(".tree-scroll [data-row-key^='s:']", button="right")
        await still(pg)
        menus[height] = await pg.evaluate(DESK_MENU)
        await pg.close()
    ok(
        "Q7 desktop menus: at most min(320, 50vh), scrolling inside when they don't fit, at least 8 from the window edge",
        None not in menus.values()
        and all(m["max"] <= m["cap"] and m["fits"] and m["edge"] >= size["menu-gap"] for m in menus.values())
        and not menus[800]["scrolls"] and menus[240]["scrolls"],
        menus,
    )

    # Q8 placeholders exist only in states §4's table: the session, question card, permission card and new session page, and an unreachable session and new session page (“Reconnecting…”, states §2);
    # and the table's reply-agent, describe-task, both cards' last row and both unreachable sentences all really appeared (this check isn't a no-op)
    allowed = [pattern(zh["detail"][k]) for k in ("replyTo", "offlineComposer", "unreachableComposer", "appOutdatedComposer", "hubOutdatedComposer", "requestChanges")]
    allowed += [pattern(zh["card"]["writeOwn"]), pattern(zh["card"]["tellInstead"]), pattern(zh["newSession"]["describe"]), pattern(zh["newSession"]["reconnecting"])]
    seen = []
    for query, steps in (
        ("theme=dark", ["openSession('s04')", "openSession('s10')", "openSession('s01')", "openSession('s15')", "newSession(null)"]),
        ("theme=dark&conn=hub", ["openSession('s01')"]),
        ("theme=dark&conn=machine", ["openSession('s01')", "newSession(null)"]),
    ):
        pg = await open_desktop(browser, base, query)
        seen += await pg.evaluate(DESK_PLACEHOLDERS)
        for step in steps:
            await pg.evaluate(f"{st}.{step}")
            await still(pg)
            seen += await pg.evaluate(DESK_PLACEHOLDERS)
        await pg.close()
    stray = sorted({p for p in seen if not any(re.match(a, p) for a in allowed)})
    table = {"replyTo": zh["detail"]["replyTo"], "describe": zh["newSession"]["describe"], "writeOwn": zh["card"]["writeOwn"], "tellInstead": zh["card"]["tellInstead"]}
    table |= {k: zh["detail"][k] for k in ("unreachableComposer", "offlineComposer")}
    met = sorted(k for k, s in table.items() if any(re.match(pattern(s), p) for p in seen))
    ok("Q8 placeholders on the desktop appear only in states §4's table: reply agent, describe task, card last row, the unreachable sentence", not stray and len(met) == len(table), (stray, met))

    # Q9 a connection problem is said once, only in the bottom area (states §2): with the hub unreachable there's no banner, that sentence appearing once in the whole window (the greyed composer's placeholder),
    # the send button's place is “Retry”, with no card, ＋ or pill; an offline device is likewise said once, without “Retry”
    pg = await open_desktop(browser, base, "theme=dark&conn=hub")
    await pg.evaluate(f"{st}.openSession('s01')")
    await still(pg)
    hub = await pg.evaluate(
        "(() => { const area = document.querySelector('main .bottom-area'); const box = area?.querySelector('textarea');"
        " return { banner: document.querySelectorAll('[role=alert]').length, box: !!box && box.disabled, retry: [...area.querySelectorAll('button')].some((b) => b.textContent.trim() === '重试'),"
        " cards: area.querySelectorAll('.composer-block').length, extras: area.querySelectorAll('input[type=file], button[aria-haspopup]').length }; })()"
    )
    hub["said"] = await pg.evaluate(DESK_SAID, zh["detail"]["unreachableComposer"])
    await pg.close()
    pg = await open_desktop(browser, base, "theme=dark&conn=machine")
    await pg.evaluate(f"{st}.openSession('s01')")
    await still(pg)
    line = await pg.evaluate("document.querySelector('main .bottom-area textarea')?.getAttribute('placeholder') ?? ''")
    machine = {"said": await pg.evaluate(DESK_SAID, line) if line else 0, "retry": await pg.locator("main .bottom-area button", has_text="重试").count()}
    await pg.close()
    ok(
        "Q9 a desktop connection problem is said once, only in the bottom area: no banner, that sentence appearing once in the whole window (the greyed composer's placeholder), with Retry when the hub is unreachable and none when the device is offline; no card, ＋ or pill",
        hub == {"banner": 0, "box": True, "retry": True, "cards": 1, "extras": 0, "said": 1}
        and bool(re.match(pattern(zh["detail"]["offlineComposer"]), line)) and machine == {"said": 1, "retry": 0},
        (hub, line, machine),
    )

    # Q10 working (motion): the working row shimmers every 2 seconds with no leading spinner, the running mark in the session list turns once every 0.9; the system's Reduce Motion stops both
    runs = {}
    pg = await open_desktop(browser, base, "theme=dark")
    for reduce in (False, True):
        await pg.emulate_media(reduced_motion="reduce" if reduce else "no-preference")
        await pg.evaluate(f"{st}.openSession('s08')")
        await settled(pg)
        runs[reduce] = await pg.evaluate(DESK_MOTION)
    await pg.close()
    ok(
        "Q10 the desktop working row shimmers every 2 seconds with no leading spinner and the running mark in the session list turns every 0.9; Reduce Motion stops both",
        runs == {False: {"shimmer": [tokens["duration"]["shimmer"]], "workingDot": 0, "spin": [tokens["duration"]["spin"]]}, True: {"shimmer": [], "workingDot": 0, "spin": []}},
        runs,
    )

    # Q12 when nothing can be sent the composer folds into a one-row narrow strip (states §2): the device offline or the hub unreachable, the box folds to one composer-line high,
    # that sentence and “Retry” vertically centered in the strip, the text not cut
    strips = {}
    for conn in ("machine", "hub"):
        pg = await open_desktop(browser, base, f"theme=dark&conn={conn}")
        await pg.evaluate(f"{st}.openSession('s01')")
        await still(pg)
        strips[conn] = await pg.evaluate(STRIP, "main .bottom-area .composer-block")
        await pg.close()
    ok(
        "Q12 on desktop with the device offline or the hub unreachable the composer folds into a one-row narrow strip (one composer-line high): that sentence and “Retry” vertically centered in the strip, the text not cut",
        all(q["h"] == q["line"] == tokens["size"]["desktop"]["composer-line"] and q["text"] <= 1 and not q["cut"] for q in strips.values())
        and strips["machine"]["retry"] is None and strips["hub"]["retry"] is not None and strips["hub"]["retry"] <= 1,
        strips,
    )

    # Q11 module page backgrounds (foundations §Materials and elevation): in light mode the devices and scheduled task pages sit on canvas, their cards surface with raised;
    # the conversation page stays win
    pg = await open_desktop(browser, base, "theme=light")
    pages = {}
    for name, step in (("devices", "setModule('devices')"), ("tasks", "setModule('tasks')"), ("session", "setModule('sessions'); window.coveDebug.state().openSession('s04')")):
        await pg.evaluate(f"{st}.{step}")
        await still(pg)
        pages[name] = await pg.evaluate(
            "(t) => { const main = document.querySelector('main'); const bg = (e) => getComputedStyle(e).backgroundColor;"
            " const cards = [...main.querySelectorAll('.shadow-raised')];"
            " const plain = (e) => getComputedStyle(e).boxShadow.replaceAll('rgba(0, 0, 0, 0) 0px 0px 0px 0px, ', '');"
            " return { page: bg(main) === t[0] ? 'canvas' : bg(main) === t[1] ? 'win' : bg(main), cards: cards.length, white: cards.every((c) => bg(c) === t[2] && plain(c) === t[3]) }; }",
            [await pg.evaluate(DESK_TOKEN, ["backgroundColor", f"var(--color-{c})"]) for c in ("canvas", "win", "surface")] + [await pg.evaluate(DESK_TOKEN, ["boxShadow", "var(--shadow-raised)"])],
        )
    await pg.close()
    ok(
        "Q11 desktop module page backgrounds: in light mode the devices and scheduled task pages sit on canvas with surface cards raised; the conversation page stays win",
        pages["devices"]["page"] == "canvas" and pages["devices"]["cards"] > 0 and pages["devices"]["white"]
        and pages["tasks"]["page"] == "canvas" and pages["tasks"]["cards"] > 0 and pages["tasks"]["white"]
        and pages["session"]["page"] == "win",
        pages,
    )


def pattern(s: str) -> str:
    """A string from the strings table as a regex: each {name} stands for anything."""
    return "^" + re.sub(r"\\\{\w+\\\}", ".+", re.escape(s)) + "$"


def fixture_codes() -> set:
    """Every error and unsent code in the fixtures: none may be on screen outside the details."""
    codes = set()

    def walk(x):
        if isinstance(x, dict):
            for k, v in x.items():
                if k in ("error", "unsent") and isinstance(v, dict) and isinstance(v.get("code"), str):
                    codes.add(v["code"])
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    walk(json.loads((ROOT / "design/fixtures/transcripts.json").read_text()))
    return codes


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
