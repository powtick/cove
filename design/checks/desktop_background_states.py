"""Background list updates, open details after completion, and single-stop refusals."""
from desktop_background import ENTRY, POP, ROWS, click, error_details, ids, key, receive, sample, snapshot
from harness import open_groups


async def updates(browser, base):
    async with sample(browser, base, "codex") as p:
        await click(p, ENTRY)
        await key(p, "ArrowDown")
        current = await p.locator(ROWS + ":focus").get_attribute("data-bg-row")
        await snapshot(p, "bg.tasks.splice(0,1);delete bg.count")
        assert "3" in await p.locator(ENTRY).inner_text()
        await snapshot(p, "bg.count=17")
        assert "3" in await p.locator(ENTRY).inner_text()
        assert "serve" in await ids(p, "data-bg-row")
        assert await p.locator(ROWS + ":focus").get_attribute("data-bg-row") == current
        await snapshot(p, "bg.tasks.push({...bg.tasks[0],id:'extra',started_at:e.state.since});bg.count++")
        assert await p.locator(ROWS + ":focus").get_attribute("data-bg-row") == current
        assert "4" in await p.locator(ENTRY).inner_text()
        await snapshot(p, "bg.incomplete=false;bg.tasks=[];e.state.subagents=[]")
        assert not await p.locator(POP).count()
        assert not await p.locator(ENTRY).count()
    async with sample(browser, base) as p:
        await snapshot(p, "bg.ended=[]")
        assert not await p.locator("button[data-bg-wake]").count()
        assert "bun test exited" in await p.locator("[data-bg-wake]").inner_text()
        await click(p, "[data-took]")
        await open_groups(p)
        assert not await p.locator('[data-bg-tool="failed"]').count()
        assert await p.locator("[data-step]").count()


async def completion(browser, base):
    async with sample(browser, base) as p:
        await click(p, ENTRY)
        await click(p, '[data-bg-row="ci"]')
        await receive(p, {"type": "stop", "id": "ci", "status": "cancelled"})
        assert "已停止" in await p.locator('[data-bg-detail="ci"]').inner_text()
        await key(p, "Escape")
        assert await ids(p, "data-bg-row") == ["review", "index", "serve"]
        assert await p.locator('[data-bg-row="serve"]:focus').count()
        await p.locator('[data-bg-row="index"]').focus()
        await snapshot(p, "e.state.subagents.find(a=>a.id==='index').status='failed'")
        assert await p.locator('[data-bg-row="serve"]:focus').count()
        await snapshot(p, "e.interactions=[];e.state.subagents.find(a=>a.id==='review').status='completed'")
        await key(p, "Enter")
        await receive(p, {"type": "stop", "id": "serve", "status": "cancelled"})
        assert "已停止" in await p.locator('[data-bg-detail="serve"]').inner_text()
        assert not await p.locator(ENTRY).count()
        await key(p, "Escape")
        assert not await p.locator(POP).count()


async def refusals(browser, base):
    async with sample(browser, base) as p:
        await click(p, ENTRY)
        for code, reason in [
            ("unexpected", "无法停止"),
            ("unknown_task", "无法停止：它已不在后台列表里"),
            ("task_not_stoppable", "无法停止：它已结束或不能单独停止"),
            ("invalid_target", "无法停止：认不准是哪一项"),
            ("capability_missing", "无法全部停止：agent 不支持"),
        ]:
            await click(p, '[data-bg-stop="serve"]')
            await receive(p, {"type": "stop", "id": "serve", "error": code})
            assert await p.locator("[data-stop-error] [role=status]").inner_text() == reason, code
            await error_details(p, code)


CASES = {
    "D181": ("a refused single stop explains only the four known errors, the rest writing that it can't stop, Details copyable with the original name", refusals),
    "D172": ("an incomplete list, async focus, zero items, and tool rows and wakes whose source is gone", updates),
    "D180": ("the focused row and an open detail end live, returning selects the neighbor, and ending the last item folds the empty list", completion),
}
