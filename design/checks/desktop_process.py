"""Finished and running tool calls share the conversation but never repeat a row."""

from harness import open_desktop, still
from projects import ST


async def process(browser, base):
    pg = await open_desktop(browser, base, "process=s01")
    await pg.evaluate(f"{ST}.openSession('s01')")
    await still(pg)
    rows = pg.locator("[data-turn] :is([data-step-group], [data-commentary], [data-step])")
    pinned = ["读取 local.env失败", "读取 secrets.env等待处理"]
    text = "nodes => nodes.map(n=>n.textContent.trim())"
    assert await rows.evaluate_all(text) == pinned, await rows.evaluate_all(text)
    assert await pg.locator(".ask-card").count() == 1
    took = pg.locator("[data-took]")
    await took.click()
    await still(pg)
    order = await rows.evaluate_all(text)
    assert order == ["读取 6 个文件", "文档里的权限说明一致。我再核对入口和配置。", "读取 2 个文件", *pinned], order
    first = pg.locator("[data-step-group]").first
    await first.click()
    await still(pg)
    assert await pg.locator("[data-step]").count() == 8
    await pg.locator('[data-step="s01/0/0"]').click()
    await still(pg)
    assert "api.md" in await pg.locator('[data-detail="s01/0/0"]').inner_text()
    await took.click()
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
    assert await rows.evaluate_all(text) == pinned[:1], await rows.evaluate_all(text)
    assert not pg.errors, pg.errors
    await pg.close()
