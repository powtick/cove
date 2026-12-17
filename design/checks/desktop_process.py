"""Tool calls between two commentaries draw as one process group that opens to them in order; failed tools fold with
the turn, only their own row carries the dot, and only actionable items stay pinned."""

from harness import open_desktop, open_groups, still
from projects import ST


async def process(browser, base):
    pg = await open_desktop(browser, base, "process=s01")
    await pg.evaluate(f"{ST}.openSession('s01')")
    await still(pg)
    rows = pg.locator("[data-turn] :is([data-commentary], [data-step])")
    pinned = ["读取 secrets.env等待处理"]
    text = "nodes => nodes.map(n=>n.textContent.trim())"
    assert await rows.evaluate_all(text) == pinned, await rows.evaluate_all(text)
    assert await pg.locator(".ask-card").count() == 1
    took = pg.locator("[data-took]")
    await took.click()
    await still(pg)
    # Closed groups build none of their rows: only the commentary between them and the pinned card show.
    assert await rows.evaluate_all(text) == ["文档里的权限说明一致。我再核对入口和配置。", *pinned], await rows.evaluate_all(text)
    groups = pg.locator("[data-turn] [data-group]")
    assert await groups.count() == 2
    assert not await groups.locator("[data-bg-dot]").count()
    await open_groups(pg)
    order = await rows.evaluate_all(text)
    expected = [
        "读取 api.md",
        "读取 auth.md",
        "读取 session.md",
        "读取 config.md",
        "读取 errors.md",
        "读取 events.md",
        "文档里的权限说明一致。我再核对入口和配置。",
        "读取 index.ts",
        "读取 handler.ts",
        "读取 local.env",
        *pinned,
    ]
    assert order == expected, order
    failed = pg.locator('[data-step="s01/0/9"][data-failed]')
    assert await failed.locator('.work-glyph [data-bg-dot="err"]').count() == 1
    assert await failed.get_attribute('aria-description') == '失败'
    assert not await failed.locator('.text-err').count()
    assert not await pg.locator('[data-step]:not([data-failed]) [data-bg-dot="err"]').count()
    await pg.locator('[data-step="s01/0/0"]').click()
    await still(pg)
    assert "api.md" in await pg.locator('[data-detail="s01/0/0"]').inner_text()
    await pg.keyboard.press("Escape")
    await still(pg)
    assert await rows.evaluate_all(text) == pinned
    for sid, doing in (("s08", "正在运行 bun run bench --rows 5000"), ("s03", "正在读 webhook.test.ts")):
        await pg.evaluate(f"{ST}.openSession('{sid}')")
        await still(pg)
        line = pg.locator("[data-working]")
        assert await line.count() == 1
        assert not await line.locator(".dot").count()
        assert await line.locator(".shimmer").inner_text() == doing
        assert await line.evaluate("e => e.lastElementChild.textContent.length > 0 && e.querySelector('.shimmer').clientHeight <= 25")
    await pg.evaluate(f"{ST}.openSession('s01')")
    await still(pg)
    assert await rows.evaluate_all(text) == pinned
    await pg.locator(".ask-card [data-choice]").first.click()
    await still(pg)
    assert await rows.evaluate_all(text) == [], await rows.evaluate_all(text)
    assert not pg.errors, pg.errors
    await pg.close()
