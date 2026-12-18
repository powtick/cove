"""One tool call, three files. Only the first file needs item/content, in two UTF-8 pages."""

from harness import ST, open_desktop, open_groups, still


FIRST_PAGE_BYTES = 299  # Includes the multibyte title.


def expected_reads(opened, session):
    return [
        dict(action="item/content", machine=opened["machine"], session=session, item="digest", field="content.1", offset=n)
        for n in (0, FIRST_PAGE_BYTES)
    ]


async def check(page, session):
    reads = "window.coveDebug.log().filter(x=>x.action==='item/content')"
    await page.evaluate(f"{ST}.openSession('{session}')")
    await still(page)
    # The edit sits in its process group, whose rows exist only while it is open; opening it reads nothing.
    await open_groups(page)
    row = page.locator(f'[data-step="{session}/0/0"]')
    detail = page.locator(f'[data-detail="{session}/0/0"]')
    blocks = detail.locator(".diff-scroll")
    assert await row.get_attribute("aria-expanded") == "false"
    assert await blocks.count() == 0
    assert await page.evaluate(reads) == []
    await still(page)
    y = (await row.bounding_box())["y"]
    await row.press("Enter")
    await still(page)
    assert await blocks.count() == 3, page.errors
    assert abs((await row.bounding_box())["y"] - y) < 2, "unfolding moved the tool row"
    assert await row.get_attribute("aria-expanded") == "true"

    async def lengths():
        return await blocks.evaluate_all("els => els.map(e => e.childElementCount)")

    buttons = detail.get_by_role("button")
    assert await lengths() == [20, 20, 1], await lengths()
    assert await buttons.all_text_contents() == ["展开全部 25 行", "展开全部 24 行"], await buttons.all_text_contents()
    paths = detail.locator("[title$='.ts']")
    assert await paths.count() == 3
    # The link carries the path. Its child lays out the two halves of the truncated name.
    assert await paths.first.evaluate("""link => {
        if (!link.matches('a[data-file]') || link.dataset.file !== link.title || link.textContent !== link.title) return false;
        const p = link.firstElementChild;
        const [head, tail] = p.children;
        return getComputedStyle(p).fontFamily.includes("Mono") && head.scrollWidth > head.clientWidth &&
            getComputedStyle(head).textOverflow === "ellipsis" && tail.textContent.endsWith("Digest.ts") &&
            tail.getBoundingClientRect().right <= p.getBoundingClientRect().right + 1;
    }"""), await paths.first.evaluate("p => p.outerHTML")
    numbers = await blocks.first.evaluate("e => [...e.children].slice(0,4).map(r=>r.children[0].textContent)")
    assert numbers == ["", "41", "42", "42"], numbers
    assert await blocks.nth(1).evaluate("e=>e.firstChild.children[0].textContent==='1' && !e.firstChild.children[1].textContent.trim()")
    assert await blocks.last.evaluate("e=>e.firstChild.children[1].textContent==='-'")
    assert await blocks.first.evaluate("""e => {
        const wide = e.children[4];
        e.scrollLeft = 80;
        const scrolled = e.scrollLeft > 0;
        return scrolled && getComputedStyle(e).overflowX==='auto' &&
            wide.offsetHeight===e.children[1].offsetHeight && getComputedStyle(wide).whiteSpace==='pre';
    }""")
    assert await detail.evaluate("e=>e.scrollWidth <= e.clientWidth + 1")
    await buttons.first.press("Space")
    await still(page)
    assert await lengths() == [25, 20, 1], await lengths()
    # Neither the clipped head/tail nor the first page contains this line.
    assert "section(title, groups, 17)" in await blocks.first.text_content()
    assert await blocks.first.evaluate("e=>e.scrollLeft > 0"), "lost horizontal position"
    assert await buttons.all_text_contents() == ["展开全部 24 行"]
    await buttons.first.click()
    await still(page)
    assert await lengths() == [25, 24, 1]
    assert await blocks.first.evaluate("e=>e.scrollLeft > 0"), "another file moved the first one"
    assert "hour23" in await blocks.nth(1).text_content()
    assert await buttons.count() == 0 and await row.get_attribute("aria-expanded") == "true"
    opened = await page.evaluate("window.coveDebug.log().find(x=>x.action==='open')")
    calls = await page.evaluate(reads)
    assert calls == expected_reads(opened, session), calls
    assert not page.errors, page.errors


async def desktop(browser, base):
    page = await open_desktop(browser, base, "diff=s04&theme=light&width=400&still=1")
    try:
        await check(page, "s04")
    finally:
        await page.close()
