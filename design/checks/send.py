"""Send from history, follow output at the end, and keep the reading position above it (components §6)."""

import json

from harness import ROOT, ST, open_desktop, still

SIZE = json.loads((ROOT / "design/tokens/tokens.json").read_text())["size"]
HIT = SIZE["touch"]["hit"]
FADE = SIZE["desktop"]["fade"]


async def desktop(browser, base):
    page = await open_desktop(browser, base, "theme=light")
    try:
        await page.evaluate(f"{ST}.openSession('s04')")
        await still(page)
        viewport = page.locator('[data-scroll="conversation"]')
        await viewport.evaluate("v => v.scrollTop = 0")
        draft = page.locator(".bottom-area textarea")
        await draft.fill("从这里继续")
        await draft.press("Enter")
        await still(page)
        assert await page.evaluate("window.coveDebug.log().filter(x => x.action === 'send').map(x => x.session)") == ["s04"]

        async def stream(text):
            await viewport.evaluate("""(v, text) => {
                const turn = [...v.querySelectorAll('[data-turn]')].at(-1);
                const output = turn.querySelector(':scope > p') ?? turn.appendChild(document.createElement('p'));
                output.textContent = text;
            }""", text)

        await follow(page, viewport, page.locator("[data-jump]"), "[data-fresh]", stream)

        await draft.fill("Check the queue")
        await draft.press("Enter")
        steer = page.get_by_role("button", name="现在插话")
        await steer.wait_for()
        await viewport.evaluate("v => v.scrollTop = 0")
        await still(page)
        assert await viewport.evaluate("v => v.scrollHeight > v.clientHeight")
        await steer.click()
        await still(page)
        assert await page.evaluate("window.coveDebug.log().filter(x => x.action === 'steer').map(x => x.session)") == ["s04"]
        assert "Check the queue" in await viewport.locator("[data-turn]").last.inner_text()
        assert await viewport.evaluate("v => Math.abs(v.scrollHeight - v.scrollTop - v.clientHeight) <= 1")
        assert not page.errors, page.errors
    finally:
        await page.close()


async def opening(browser, base):
    """A finished session opens at the start of its final answer, once; then where it was left (components §6)."""
    page = await open_desktop(browser, base, "theme=light", 1100, 420)
    viewport = page.locator('[data-scroll="conversation"]')

    async def visit(session):
        await page.evaluate(f"{ST}.openSession('{session}')")
        await still(page)
        return await viewport.evaluate("""v => {
            const answer = [...v.querySelectorAll('[data-turn]')].at(-1).querySelector('[data-answer]');
            const edge = v.getBoundingClientRect().top + parseFloat(getComputedStyle(v).paddingTop);
            return {
                answer: answer && Math.round(answer.getBoundingClientRect().top - edge),
                top: Math.round(v.scrollTop),
                gap: Math.round(v.scrollHeight - v.scrollTop - v.clientHeight),
                jump: !!document.querySelector('[data-jump]'),
                fresh: !!document.querySelector('[data-jump] [data-fresh]'),
            };
        }""")

    try:
        first = await visit("s04")
        assert abs(first["answer"] - FADE) <= 1 and first["gap"] > 420 and first["jump"] and not first["fresh"], first
        # Read to its end, or up to somewhere: that is where it opens again.
        for top in [1e6, 300]:
            await viewport.evaluate("(v, top) => v.scrollTop = top", top)
            await still(page)
            left = await viewport.evaluate("v => Math.round(v.scrollTop)")
            await visit("s06")
            again = await visit("s04")
            assert abs(again["top"] - left) <= 1, (left, again)
        # Waiting for an answer it opens at its end; finished meanwhile, at the start of what it said.
        await page.evaluate("window.coveDebug.simulate('s04', 'asking')")
        await visit("s06")
        await viewport.evaluate("v => v.scrollTop = v.scrollHeight")
        await visit("s04")
        await viewport.evaluate("v => v.scrollTop = v.scrollHeight")
        await still(page)
        await visit("s06")
        await page.evaluate("window.coveDebug.simulate('s04', 'stopped')")
        finished = await visit("s04")
        assert abs(finished["answer"] - FADE) <= 1 and finished["gap"] > 420, finished
        # Running, failed and short ones show their end.
        for session in ["s08", "s05", "s16"]:
            end = await visit(session)
            assert abs(end["gap"]) <= 1 and not end["jump"], (session, end)
        assert not page.errors, page.errors
    finally:
        await page.close()


async def follow(page, viewport, jump, dot, stream):
    read = """v => {
        const [prev, last] = [...v.querySelectorAll('[data-turn]')].slice(-2);
        const line = v.querySelector('[data-working]');
        const edge = v.getBoundingClientRect().top + parseFloat(getComputedStyle(v).paddingTop);
        const bottom = v.getBoundingClientRect().bottom - parseFloat(getComputedStyle(v).paddingBottom);
        return {
            prior: prev.getBoundingClientRect().bottom - edge,
            prompt: last.getBoundingClientRect().top - edge,
            gap: v.scrollHeight - v.scrollTop - v.clientHeight,
            visible: line && line.getBoundingClientRect().bottom <= bottom + 1,
            top: v.scrollTop,
        };
    }"""
    assert await viewport.locator(".shimmer").all_text_contents() == ["正在思考"]
    assert "0:00" in await viewport.locator("[data-working]").inner_text()
    start = await viewport.evaluate(read)
    assert start["prior"] > 0 and start["prompt"] > max(start["prior"], HIT) and start["visible"] and abs(start["gap"]) <= 1, start
    for text in ["Short reply", "Long reply. " * 700]:
        await stream(text)
        await still(page)
        following = await viewport.evaluate(read)
        assert abs(following["gap"]) <= 1 and following["visible"] and not await jump.is_visible(), following
    await viewport.evaluate("v => v.scrollTop -= v.clientHeight")
    await still(page)
    above = await viewport.evaluate(read)
    await stream("Long reply. " * 1000)
    await still(page)
    reading = await viewport.evaluate(read)
    assert reading["top"] == above["top"] and reading["gap"] > above["gap"] > 0, (above, reading)
    assert await jump.locator(dot).is_visible()
    await jump.click()
    await still(page)
    await stream("More text. " * 1200)
    await still(page)
    assert abs((await viewport.evaluate(read))["gap"]) <= 1 and not await jump.is_visible()
    assert not page.errors, page.errors
