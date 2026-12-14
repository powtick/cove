"""Slash commands, including a rejection after a stale command list (components §7)."""

from harness import ST, choose_model, open_desktop, still


async def interactive(browser, base):
    pg = await open_desktop(browser, base)
    pg.set_default_timeout(5000)
    try:
        await pg.evaluate(f"{ST}.openSession('s04')")
        await still(pg)
        box = pg.locator(".bottom-area textarea").last
        sends = "window.coveDebug.log().filter(x=>['send','queue','resend'].includes(x.action))"
        await box.fill("/model")
        await box.press("Enter")
        await still(pg)
        assert await pg.get_by_role("menu").count() and await box.input_value() == ""
        assert await pg.locator('main button[aria-label="模型"][aria-expanded="true"]').count() == 1
        await pg.keyboard.press("Escape")
        await still(pg)
        await box.fill("/permissions")
        await pg.get_by_role("option", name="/permissions").click()
        await still(pg)
        assert await pg.get_by_role("menu").count() and not await box.input_value()
        assert await pg.locator('main button[aria-label="权限"][aria-expanded="true"]').count() == 1
        await pg.keyboard.press("Escape")
        await still(pg)
        await box.fill("/help")
        await box.press("Escape")
        await box.press("Enter")
        await still(pg)
        reason = "无法运行命令：它要在终端里操作"
        assert await pg.locator(".bottom-area").get_by_text(reason, exact=True).count() == 1
        assert await box.input_value() == "/help" and not await pg.evaluate(sends)
        await box.fill("")
        # A command already on its way when the agent reports that it opens a terminal UI.
        await pg.evaluate("window.coveDebug.submit('s04', '/model')")
        await still(pg)
        failure = pg.locator("[data-send-failure]")
        assert await failure.get_by_text(reason, exact=True).count() == 1
        assert not await failure.get_by_text("重发", exact=True).count()
        await box.fill("/model ")
        await box.press("Enter")
        await still(pg)
        await choose_model(pg, "deepseek-flash")
        await choose_model(pg, "max")
        await box.fill("continue after switching")
        await box.press("Enter")
        await still(pg)
        assert "deepseek-flash" in await pg.locator('main [aria-label="模型"]').inner_text()
        assert not await pg.locator("[data-switching]").count()
        assert await pg.evaluate(sends) == [dict(action="send", session="s04", machine="mini")] * 2
        assert await pg.get_by_text("continue after switching", exact=True).count() == 1
        assert not pg.errors, pg.errors
    finally:
        await pg.close()


async def switch_failure(browser, base):
    pg = await open_desktop(browser, base, "theme=dark")
    try:
        await pg.evaluate("""async () => {
            const {recordSwitchRefusal} = await import("/src/data/outbox.ts");
            recordSwitchRefusal("s04", {input:"rejected", model:"demo", reason:"service_removed"});
            window.coveDebug.state().openSession("s04");
        }""")
        await still(pg)
        card = pg.locator("main [data-switch-failure]")
        assert await card.locator("p").all_inner_texts() == ["无法换成 demo：模型已删除"]
        assert not await card.locator("time").count()
        before = (await card.bounding_box())["height"]

        # The same refusal comes back with a timestamp and a confirmed restoration.
        await pg.evaluate("""async () => {
            const {transcriptOf} = await import("/src/transcript.ts");
            const {switchLines} = await import("/src/data/switches.ts");
            const s = window.coveDebug.state();
            const doc = transcriptOf(s.snap.sessions.find(x => x.id === "s04"), "zh");
            const record = {id:"a", input_id:"rejected", at:"2026-12-13T09:02:00Z", outcome:"failed",
                target:{service:"other", model:"demo"}, reason:"service_removed", restored:{service:null, model:"native"}};
            window.duplicateFailure = false;
            new MutationObserver(() => {
                if (document.querySelectorAll("main [data-switch-failure]").length > 1) window.duplicateFailure = true;
            }).observe(document.querySelector("main"), {childList:true, subtree:true});
            doc.switchFailures = switchLines({items:[]}, doc.turns, [], [record]);
            window.coveDebug.simulate("s04", "stopped");
        }""")
        await still(pg)
        assert await card.locator("p").all_inner_texts() == ["无法换成 demo：模型已删除。已退回 native"]
        assert not await pg.evaluate("window.duplicateFailure")
        after = (await card.bounding_box())["height"]
        assert after == before and not await card.locator("time").count(), (before, after)
        assert not pg.errors, pg.errors
    finally:
        await pg.close()
