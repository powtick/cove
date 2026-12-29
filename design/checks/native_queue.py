"""Native queue actions and interrupt returns in the sample composer (flows §3–4)."""

from harness import ST, open_desktop, still


async def enqueue(page):
    box = page.locator(".bottom-area textarea").last
    for text in ["先看日志", "再看横向滚动"]:
        await box.fill(text)
        await box.press("Enter")
    await still(page)
    rows = page.locator(".bottom-area li")
    assert await rows.count() == 2
    assert not await rows.first.get_by_role("button").count()
    assert await rows.last.get_by_role("button", name="现在插话").count() == 1
    assert await rows.last.get_by_role("button", name="撤回").count() == 1
    return box, rows


async def steer(browser, base):
    pg = await open_desktop(browser, base)
    try:
        await pg.evaluate(f"{ST}.openSession('s08')")
        box, rows = await enqueue(pg)
        await box.fill("草稿")
        await rows.last.get_by_role("button", name="撤回").click()
        await still(pg)
        assert await box.input_value() == "先看日志\n再看横向滚动\n草稿"
        assert not await rows.count()
        await enqueue(pg)
        await rows.last.get_by_role("button", name="现在插话").click()
        await still(pg)
        assert not await rows.count()
        assert await pg.evaluate("window.coveDebug.log().filter(x=>x.action==='steer').length") == 1
        body = await pg.locator(".conversation-scroll").inner_text()
        assert "先看日志" in body and "再看横向滚动" in body
        assert await pg.evaluate(f"{ST}.snap.sessions.find(s=>s.id==='s08').phase") == "running"
    finally:
        await pg.close()


async def interrupt(browser, base):
    for session in ["s03", "s08"]:
        pg = await open_desktop(browser, base, "interrupt=hold")
        try:
            await pg.evaluate(f"{ST}.openSession('{session}')")
            box, rows = await enqueue(pg)
            if session == "s03":
                await rows.last.get_by_role("button", name="撤回").click()
                await still(pg)
                assert await rows.count() == 1 and await box.input_value() == "再看横向滚动"
            await box.fill("草稿")
            await pg.get_by_role("button", name="中断", exact=True).click()
            await pg.evaluate(f"window.coveDebug.settleInterrupt('{session}','interrupted')")
            await still(pg)
            sends = await pg.evaluate("window.coveDebug.log().filter(x=>x.action==='send').length")
            if session == "s03":
                assert sends == 0 and not await rows.count()
                assert await box.input_value() == "先看日志\n草稿"
            else:
                assert sends == 1 and await box.input_value() == "草稿"
                assert not await rows.get_by_text("发送", exact=True).count()
        finally:
            await pg.close()


CASES = {
    "D21": ("the last row steers or recalls the group, preserving drafts", steer),
    "D104b": ("interrupt returns native messages or lets them send without a pause", interrupt),
}
