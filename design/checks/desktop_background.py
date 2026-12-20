"""Desktop session-local work. The mock hub only supplies snapshots and replies."""
from contextlib import asynccontextmanager

from harness import ST, open_desktop, still

BG = "window.coveDebug.background"
ENTRY = "[data-bg-entry]"
PANEL = "[data-agent-panel]"
POP = "[data-bg-pop]"
ROWS = "[data-bg-row]"
BOX = PANEL + " textarea"
STOP = "[data-bg-stop]"


@asynccontextmanager
async def sample(browser, base, name="claude", extra="", width=1440):
    p = await open_desktop(browser, base, f"background={name}&still=1{extra}", width, 900)
    try:
        p.set_default_timeout(3500)
        await still(p)
        assert await p.locator(ENTRY).count() == 1, p.errors
        yield p
        assert not p.errors, p.errors
    finally:
        await p.close()

async def click(p, selector):
    await p.locator(selector).first.click()
    await still(p)

async def key(p, value):
    await p.keyboard.press(value)
    await still(p)

async def ids(p, attr):
    return await p.locator(f"[{attr}]").evaluate_all("(xs,attr)=>xs.map(x=>x.getAttribute(attr))", attr)

async def commands(p, name):
    return await p.evaluate(f"{BG}.log().filter(x=>x.action==='{name}')")

async def receive(p, event):
    await p.evaluate(f"e=>{BG}.receive(e)", event)
    await still(p)

async def snapshot(p, change):
    await p.evaluate(f"""()=>{{const b={BG},e=b.snapshot(),bg=e.state.background;
        {change}; b.receive(e)}}""")
    await still(p)

async def cards(browser, base):
    async with sample(browser, base) as p:
        assert await ids(p, "data-agent-card") == ["done", "index", "review"]
        assert await p.get_by_role("button", name="Agent，审查改动").count() == 2
        assert "正在编辑" in await p.locator('[data-agent-card="index"]').inner_text()
        assert "rm -rf" in await p.locator('[data-agent-card="review"]').inner_text()
        assert await p.locator('[data-agent-card="review"] .work-glyph[data-state="wait"] [data-bg-dot="wait"]').count() == 1
        for plain in ("index", "done"):
            assert not await p.locator(f'[data-agent-card="{plain}"] :is([data-bg-dot], .work-glyph[data-state])').count()
        assert "运行中" in (await p.locator('[data-agent-card="index"]').get_attribute("aria-label") or "")
        assert not await p.locator("[data-agent-card] [data-bg-stop]").count()
        assert "验证增量索引" in await p.locator("[data-bg-head]").inner_text()
        assert await p.get_by_role("button", name="后台，4 项").count()
        await click(p, "[data-took]")
        assert await ids(p, "data-agent-card") == ["done", "index", "review"]
        assert await ids(p, "data-bg-tool") == ["serve", "ci", "failed"]
        for running in ("serve", "ci"):
            assert not await p.locator(f'[data-bg-tool="{running}"] :is([data-bg-dot], .work-glyph[data-state])').count()
            assert await p.locator(f'[data-bg-tool="{running}"] .work-glyph > svg').evaluate("s => getComputedStyle(s).maskImage") == "none"
        failed = p.locator('[data-bg-tool="failed"]')
        assert await failed.locator('.work-glyph[data-state="err"] [data-bg-dot="err"]').count() == 1
        assert await failed.get_attribute('aria-description') == '失败'
        assert '退出码' not in await failed.inner_text() and '失败' not in await failed.inner_text()
        assert await p.locator('[data-bg-tool="failed"] .work-glyph > svg').evaluate("s => getComputedStyle(s).maskImage") != "none"
        await snapshot(p, "bg.count=19;e.state.subagents[0].name='';e.state.subagents[1].name='';e.state.subagents[1].type=''")
        assert await p.get_by_role("button", name="后台，4 项").count()
        assert (await p.locator('[data-agent-card="done"]').inner_text()).count("Explore") == 1
        assert "Agent" in await p.locator('[data-agent-card="index"]').inner_text()

async def panel(browser, base):
    async with sample(browser, base) as p:
        review = '[data-agent-card="review"]'
        await p.locator(review).focus()
        await key(p, "Enter")
        assert await p.locator(BOX + ":focus").count()
        assert await p.locator(review + '[aria-expanded="true"]').count()
        assert (await p.locator(PANEL).bounding_box())["width"] == 440
        assert await p.locator(".ask-card").count() == await p.locator(PANEL + " .ask-card").count() == 1
        await key(p, "1")
        assert await p.locator(BOX).input_value() == "1"
        assert not await commands(p, "interaction/respond")
        await p.locator(BOX).fill("审查")
        await click(p, '[data-agent-card="inner"]')
        assert await p.locator('[data-agent-panel="inner"] [data-bg-tool="nested"]').count()
        assert not await p.locator(BOX).input_value()
        await p.locator(BOX).fill("缓存")
        await click(p, "[data-agent-back]")
        assert await p.locator(BOX).input_value() == "审查"
        await click(p, review)
        assert not await p.locator(PANEL).count()
        assert await p.locator(".ask-card").count() == 1
        await click(p, '[data-agent-card="done"]')
        assert "入口在 search/indexer.ts" in await p.locator(PANEL).inner_text()
        await click(p, "[data-agent-letter]")
        assert not await p.locator(PANEL).count()


async def window(browser, base):
    async with sample(browser, base, width=1439, extra="&interrupt=hold") as p:
        await click(p, '[data-agent-card="index"]')
        assert (await p.locator(PANEL).bounding_box())["width"] == (await p.locator("main").bounding_box())["width"]
        assert not await p.locator("[data-scroll=conversation]:visible").count()
        await p.locator(BOX).fill("不丢")
        await p.set_viewport_size({"width": 1440, "height": 900})
        await still(p)
        assert (await p.locator(PANEL).bounding_box())["width"] == 440
        assert await p.locator(BOX).input_value() == "不丢"
        await key(p, "Escape")
        assert await p.locator(PANEL).count()
        await snapshot(p, "e.interactions=[]; e.state.activity='working'")
        await p.locator(BOX).focus()
        await key(p, "Meta+.")
        assert await p.evaluate("window.coveDebug.log().filter(x=>x.action==='interrupt').map(x=>x.session)") == ["s01"]
        assert not await commands(p, "session/background_stop")
        await p.set_viewport_size({"width": 1100, "height": 900})
        await click(p, "[data-agent-back]")
        assert not await p.locator(PANEL).count()


async def popup(browser, base):
    async with sample(browser, base) as p:
        await p.locator(ENTRY).focus()
        await key(p, "Space")
        box = await p.locator(POP).bounding_box()
        anchor = await p.locator(ENTRY).bounding_box()
        assert box["width"] == 440 and box["height"] <= 450 and box["y"] + box["height"] <= anchor["y"] + 1
        assert await ids(p, "data-bg-row") == ["review", "index", "serve", "ci"]
        assert await p.locator('[data-bg-row="review"] .work-glyph[data-state="wait"] [data-bg-dot="wait"]').count() == 1
        for running in ("index", "serve", "ci"):
            assert not await p.locator(f'[data-bg-row="{running}"] :is([data-bg-dot], .work-glyph[data-state])').count()
        assert await p.locator(ROWS + ":focus").get_attribute("data-bg-row") == "review"
        for _ in range(2):
            await key(p, "ArrowDown")
        await key(p, "Tab")
        assert await p.locator(STOP + ":focus").get_attribute("data-bg-stop") == "serve"
        await key(p, "Shift+Tab")
        await key(p, "Enter")
        assert await p.locator('[data-bg-detail="serve"]').count()
        await key(p, "Escape")
        assert await p.locator(ROWS + ":focus").get_attribute("data-bg-row") == "serve"
        await key(p, "Escape")
        assert await p.locator(ENTRY + ":focus").count()
        await click(p, ENTRY)
        await key(p, "Enter")
        assert not await p.locator(POP).count()
        assert await p.locator(BOX + ":focus").count()

    async with sample(browser, base, "codex") as p:
        await click(p, ENTRY)
        rows = await ids(p, "data-bg-row")
        for arrow, target in [("ArrowUp", rows[-1]), ("ArrowDown", rows[0])]:
            await p.locator("[data-stop-all] button").focus()
            await key(p, arrow)
            assert await p.locator(ROWS + ":focus").get_attribute("data-bg-row") == target


async def task(browser, base):
    async with sample(browser, base) as p:
        assert await ids(p, "data-bg-wake") == ["failed"]
        await click(p, "[data-bg-wake]")
        assert not await p.locator("[data-bg-back]").count()
        assert "退出码 1" in await p.locator(POP).inner_text()
        assert await p.locator("[data-bg-tail] span[style]").count() >= 2
        assert not await p.locator(POP + " " + STOP).count()
        await key(p, "Escape")
        await click(p, "[data-took]")
        await click(p, '[data-bg-tool="serve"]')
        assert "$ bun run dev" in await p.locator(POP).inner_text()
        await snapshot(p, "e.tails.serve='row\\n'.repeat(100)")
        tail = p.locator("[data-bg-tail]")
        assert await tail.evaluate("x=>x.scrollTop>0 && x.scrollTop+x.clientHeight>=x.scrollHeight-1")
        await tail.evaluate("x=>x.scrollTop=0")
        await snapshot(p, "e.tails.serve+='latest'")
        assert await tail.evaluate("x=>x.scrollTop===0")
        await snapshot(p, "e.tails={}")
        assert "Watching for changes" in await p.locator(POP).inner_text()
        await snapshot(p, "delete bg.tasks.find(t=>t.id==='serve').last_line")
        assert not await tail.count()


async def monitor(browser, base):
    async with sample(browser, base) as p:
        await click(p, ENTRY)
        await click(p, '[data-bg-row="ci"]')
        text = await p.locator(POP).inner_text()
        assert all(x in text for x in ["gh run watch 482", "12 次事件", "到期", "Build started", "Search tests passed"])
        assert text.index("Build started") < text.index("Search tests passed")
        await snapshot(p, "e.events.ci=Array.from({length:80},(_,i)=>({text:'event-'+i}))")
        assert await p.locator("[data-bg-events]").evaluate("x=>x.scrollTop>0 && x.scrollTop+x.clientHeight>=x.scrollHeight-1")
        await snapshot(p, "e.events={};bg.tasks.find(t=>t.id==='ci').last_event_text='just one'")
        text = await p.locator(POP).inner_text()
        assert "just one" in text and "Build started" not in text
        await key(p, "Escape")
        await p.locator('[data-bg-row="ci"]').click(button="right")
        await still(p)
        assert await p.get_by_role("menuitem", name="复制命令").count()
        assert await p.get_by_role("menuitem", name="停止").count()
        await key(p, "Escape")
        assert await p.locator(POP).count() and not await p.get_by_role("menuitem", name="停止").count()


async def schedule(browser, base):
    async with sample(browser, base, "agy") as p:
        assert "已到点" in await p.locator("[data-bg-wake]").inner_text()
        await click(p, ENTRY)
        assert await ids(p, "data-bg-group") == ["agent", "task", "schedule"]
        assert await ids(p, "data-bg-stop") == ["serve"]
        await click(p, '[data-bg-row="daily"]')
        text = await p.locator(POP).inner_text()
        assert "每天" in text and "下次触发" in text and "事件" not in text
        await snapshot(p, "bg.tasks.find(x=>x.id==='daily').cron='0 9 * * 1,3,6'")
        assert "每周" in await p.locator(POP).inner_text()
        await snapshot(p, "bg.tasks.find(x=>x.id==='daily').cron='5,40 9-18 * * 1,3,6'")
        assert "5,40 9-18 * * 1,3,6" in await p.locator(POP + " code").inner_text()
        await key(p, "Escape")
        assert "night" not in await ids(p, "data-bg-row")
        await key(p, "Escape")
        await click(p, "[data-bg-wake]")
        assert "一次" in await p.locator(POP).inner_text()
        assert not await p.locator(STOP).count()


async def error_details(p, code):
    error = p.locator("[data-stop-error]")
    details = error.get_by_role("button", name="详情", exact=True)
    assert await details.count() == 1 and code not in await error.inner_text()
    await details.click()
    await still(p)
    assert await error.locator("code").inner_text() == code
    copy = error.get_by_role("button", name="复制", exact=True)
    assert await copy.is_visible()
    assert await copy.evaluate("""el => {
        const parent = el.parentElement.getBoundingClientRect(), b = el.getBoundingClientRect();
        return Math.min(b.top - parent.top, parent.bottom - b.bottom, parent.right - b.right) >= 4;
    }""")


async def single(browser, base):
    async with sample(browser, base) as p:
        await click(p, ENTRY)
        assert await p.locator('[data-bg-stop="review"]').count() == 1
        await snapshot(p, "bg.tasks.find(x=>x.id==='review').stoppable=false")
        assert not await p.locator('[data-bg-stop="review"]').count()
        stop = '[data-bg-stop="serve"]'
        await click(p, stop)
        assert await p.locator(stop).is_disabled()
        assert "正在停止" in await p.locator(POP).inner_text()
        assert [x["task"] for x in await commands(p, "session/background_stop")] == ["serve"]
        await receive(p, {"type": "stop", "id": "serve", "error": "task_not_stoppable"})
        await error_details(p, "task_not_stoppable")
        await click(p, stop)
        await receive(p, {"type": "stop", "id": "serve", "status": "cancelled"})
        assert "serve" not in await ids(p, "data-bg-row")
        assert "3" in await p.locator(ENTRY).inner_text()
        assert not await p.locator(stop).count()
        assert await p.locator('[data-bg-row="ci"]:focus').count()
        await click(p, '[data-bg-row="index"]')
        await click(p, '[data-bg-stop="index"]')
        await snapshot(p, "e.state.subagents[1].status='completed'")
        await receive(p, {"type": "stop", "id": "index", "status": "cancelled"})
        assert "已停止" not in await p.locator(PANEL).inner_text()


async def batch(browser, base):
    async with sample(browser, base, "codex", width=360) as p:
        assert not await p.locator("[data-bg-wake]").count()
        await click(p, ENTRY)
        assert not await p.locator(STOP).count()
        header = p.locator('[data-bg-group="task"] > header')
        stop_all = header.locator("[data-stop-all] button")
        expected_sent = 0
        for code, reason in [
            ("store_failed", "无法停止"),
            ("unexpected", "无法停止"),
            ("archived", "无法停止"),
            ("timed_out", "无法停止"),
            ("capability_missing", "无法全部停止：agent 不支持"),
        ]:
            await click(p, "[data-stop-all]")
            expected_sent += 1
            sent = await commands(p, "session/background_stop")
            assert len(sent) == expected_sent and sent[-1].get("all") is True and "task" not in sent[-1]
            assert await stop_all.is_disabled()
            assert "正在停止" in await p.locator(POP).inner_text()
            assert not await header.locator("[data-stop-error]").count()
            await receive(p, {"type": "stop", "all": True, "error": code})
            assert await header.locator("[data-stop-error] [role=status]").inner_text() == reason, code
            await error_details(p, code)
            assert not await stop_all.is_disabled()
            assert await stop_all.inner_text() == "全部停止"
            assert len(await commands(p, "session/background_stop")) == expected_sent
        assert await header.locator("[data-stop-error] code").evaluate("el=>el.offsetHeight<=parseFloat(getComputedStyle(el).lineHeight)+1")
        await click(p, "[data-stop-all]")
        expected_sent += 1
        sent = await commands(p, "session/background_stop")
        assert len(sent) == expected_sent and sent[-1].get("all") is True and "task" not in sent[-1]
        assert not await header.locator("[data-stop-error]").count()
        await receive(p, {"type": "stop", "all": True, "status": "cancelled"})
        assert not await p.locator("[data-stop-all]").count()
        assert "1" in await p.locator(ENTRY).inner_text()
        await click(p, '[data-bg-row="review"]')
        assert await p.locator("[data-readonly]").count()
        assert not await p.locator(BOX).count()
        assert await p.locator("[data-agent-scroll]:focus").count()

    async with sample(browser, base, "codex", extra="&lang=en&theme=dark", width=360) as p:
        await click(p, ENTRY)
        header = p.locator('[data-bg-group="task"] > header')
        stop_all = header.locator("[data-stop-all] button")
        for code, reason in [
            ("store_failed", "Couldn't stop"),
            ("capability_missing", "Couldn't stop all: the agent doesn't support it"),
        ]:
            await click(p, "[data-stop-all]")
            await receive(p, {"type": "stop", "all": True, "error": code})
            assert await header.locator("[data-stop-error] [role=status]").inner_text() == reason, code
            error = header.locator("[data-stop-error]")
            assert code not in await error.inner_text()
            await error.get_by_role("button", name="Details", exact=True).click()
            await still(p)
            assert await error.locator("code").inner_text() == code
            assert not await stop_all.is_disabled()
            assert await stop_all.inner_text() == "Stop All"


async def message(browser, base):
    async with sample(browser, base) as p:
        await click(p, '[data-agent-card="index"]')
        await p.locator(BOX).fill("继续检查")
        await key(p, "Enter")
        sent = await commands(p, "session/agent_message")
        assert len(sent) == 1 and sent[0]["agent"] == "index"
        assert await p.locator("[data-agent-queued]").count()
        assert not await p.locator("[data-agent-queued] button").count()
        await receive(p, {"type": "delivery", "key": sent[0]["idempotency_key"], "agent": "index"})
        assert not await p.locator("[data-agent-queued]").count()
        assert "继续检查" in await p.locator("[data-agent-scroll]").inner_text()
        await click(p, '[data-agent-card="done"]')
        await p.locator(BOX).fill("复查")
        await key(p, "Enter")
        assert not await p.locator("[data-agent-queued]").count()
        last = (await commands(p, "session/agent_message"))[-1]
        await receive(p, {"type": "delivery", "key": last["idempotency_key"], "agent": "done", "error": "invalid_target"})
        assert "认不准" in await p.locator("[data-agent-scroll]").inner_text()
        await error_details(p, "invalid_target")
    async with sample(browser, base, extra="&reject=1") as p:
        await click(p, '[data-agent-card="index"]')
        await p.locator(BOX).fill("稍后发")
        await key(p, "Enter")
        assert await p.locator(BOX).input_value() == "稍后发" and not await commands(p, "session/agent_message")


async def replies(browser, base):
    async with sample(browser, base) as p:
        await click(p, '[data-agent-card="review"]')
        await click(p, ".ask-card [data-choice]")
        sent = await commands(p, "interaction/respond")
        assert len(sent) == 1 and sent[0]["occurrence"] == "run-2" and sent[0]["option"] == "once"
        assert await p.locator('fieldset[disabled] .ask-card').count()
        await receive(p, {"type": "answer", "key": sent[0]["idempotency_key"], "error": "timed_out"})
        assert await p.locator(PANEL + " [data-answer-error]").count()
        await click(p, "[data-answer-retry]")
        assert (await commands(p, "interaction/respond")) == sent * 2
        await snapshot(p, "e.interactions[0].occurrence='run-3'")
        await receive(p, {"type": "answer", "key": sent[0]["idempotency_key"]})
        assert await p.locator(".ask-card").count() == 1
        await snapshot(p, "delete e.interactions[0].subagent")
        assert not await p.locator(PANEL + " .ask-card").count()
        assert not await p.locator('[data-bg-dot="wait"]').count()
        await snapshot(p, "e.interactions[0].occurrence='run-4'")
        assert not await p.evaluate(f"{BG}.notices().some(n=>!n.item)")


async def kinds(browser, base):
    for kind in ["question", "form", "plan_approval"]:
        async with sample(browser, base, extra=f"&card={kind}") as p:
            await click(p, '[data-agent-card="review"]')
            ask = p.locator(PANEL + " .ask-card")
            assert await ask.count() == 1, kind
            if kind == "form":
                await ask.locator("input").first.fill("25")
                await ask.get_by_role("button", name="提交").click()
            else:
                await ask.locator("[data-choice]").first.click()
            await still(p)
            answers = await commands(p, "interaction/respond")
            assert len(answers) == 1 and answers[0]["occurrence"] == "run-2", (kind, answers)
            if kind == "question":
                assert answers[0]["answers"][0]["options"] == ["index"]
            elif kind == "form":
                assert answers[0]["values"]["limit"] == 25
            else:
                assert answers[0]["option"] == "execute"
            await receive(p, {"type": "answer", "key": answers[0]["idempotency_key"]})
            assert not await p.locator(".ask-card").count()

    for name in ["跳过", "不回答"]:
        async with sample(browser, base, extra="&card=question") as p:
            await click(p, '[data-agent-card="review"]')
            await p.locator(PANEL + " .ask-card").get_by_role("button", name=name, exact=True).click()
            await still(p)
            sent = await commands(p, "interaction/respond")
            assert len(sent) == 1 and "answers" not in sent[0], sent
            assert [sent[0][k] for k in ("session", "interaction", "occurrence", "choice")] == ["s01", "ask-question", "run-2", "decline"], sent
            await receive(p, {"type": "answer", "key": sent[0]["idempotency_key"]})
            assert not await p.locator(".ask-card").count()


async def notifications(browser, base):
    async with sample(browser, base, extra="&card=form") as p:
        await p.evaluate(f"{BG}.notify('inner')")
        body = p.locator("[data-work-notice] .line-clamp-2")
        for title, prompt, expected in (
            ("检查参数", "请输入上限", "请求确认：检查参数"),
            ("  ", "请输入上限", "请求确认：请输入上限"),
            ("", "  ", "停在一个画面上"),
        ):
            await snapshot(p, f"Object.assign(e.interactions[0], {{title: '{title}', prompt: '{prompt}'}})")
            assert await body.inner_text() == expected, await body.inner_text()

    async with sample(browser, base) as p:
        notices = await p.evaluate(f"{BG}.notices()")
        assert [n["item"] for n in notices] == ["inner"]
        await snapshot(p, "bg.tasks[0].status='failed'")
        await snapshot(p, "bg.tasks[0].status='failed'")
        assert await p.evaluate(f"{BG}.notices()") == notices
        assert not await p.locator("[data-work-notice]").count()
        await p.evaluate(f"{BG}.notify('inner')")
        notice = p.locator("[data-work-notice]")
        await notice.wait_for()
        assert await notice.locator(".line-clamp-2").inner_text() == "请求运行一条命令", await notice.inner_text()
        await click(p, "[data-work-notice]")
        assert await p.locator('[data-agent-panel="inner"] .ask-card').count()
        await snapshot(p, "bg.tasks=[];e.state.subagents=[];e.interactions=[]")
        assert not await p.locator(ENTRY).count()
        await p.evaluate(f"{BG}.notify('failed')")
        await still(p)
        assert not await p.locator("[data-work-notice]").count()

    async with sample(browser, base) as p:
        await click(p, "[data-took]")
        await click(p, '[data-bg-tool="failed"]')
        assert await p.locator('[data-bg-detail="failed"]').is_visible()
        assert "退出码 1" in await p.locator(POP).inner_text()
        box = await p.locator(POP).bounding_box()
        assert 0 < box["y"] and box["y"] + box["height"] < 900, box


async def history(browser, base):
    async with sample(browser, base) as p:
        await snapshot(p, """const note = e.items.find(i=>i.id==='note');
            for(let i=0;i<60;i++) e.items.push({...note,id:'note-'+i})""")
        await click(p, '[data-agent-card="index"]')
        scroll = p.locator("[data-agent-scroll]")
        assert await scroll.evaluate("x=>x.scrollTop>100")
        await scroll.evaluate("x=>x.scrollTop=73")
        await p.locator(BOX).fill("留在这里")
        await p.evaluate(f"{ST}.openSession('s04')")
        await still(p)
        await p.evaluate(f"{ST}.openSession('s01')")
        await still(p)
        assert await p.locator('[data-agent-panel="index"]').count()
        assert await p.locator(BOX).input_value() == "留在这里"
        assert await scroll.evaluate("x=>x.scrollTop") == 73
        await click(p, 'main button[aria-label="文件"]')
        assert not await p.locator(PANEL).count()
        await click(p, '[data-agent-card="index"]')
        assert not await p.locator("[data-file-tree]").count()
        assert await scroll.evaluate("x=>x.scrollTop") == 73


async def delivery(browser, base):
    async with sample(browser, base) as p:
        await click(p, '[data-agent-card="index"]')
        await p.locator(BOX).fill("检查分支")
        await key(p, "Enter")
        assert await p.locator("[data-agent-queued]").count()
        await snapshot(p, """const u=e.items[0]; e.items.push({...u,id:'delivered',
            parent:'call-index',body:{...u.body,text:'检查分支'}})""")
        assert not await p.locator("[data-agent-queued]").count()
        assert (await p.locator(PANEL).inner_text()).count("检查分支") == 1
        await snapshot(p, "e.state.subagents[1].name='x'.repeat(250)")
        assert await p.locator('[data-agent-card="index"]').evaluate("""x=>{
            const t=x.querySelector('time');
            return t.clientWidth>=t.scrollWidth && t.getBoundingClientRect().right<x.getBoundingClientRect().right;
        }""")
        await click(p, '[data-agent-card="review"]')
        assert await p.locator('[data-agent-card="inner"] .text-text3').first.evaluate("x=>x.scrollWidth<=x.clientWidth")
        assert not await p.locator(PANEL).get_by_role("button", name="发送", exact=True).count()


async def plan(browser, base):
    async with sample(browser, base, extra="&card=plan_approval") as p:
        await click(p, '[data-agent-card="review"]')
        await p.locator(PANEL).get_by_role("button", name="阅读全文").click()
        await still(p)
        assert await p.locator("article").count() and not await p.locator(PANEL).count()
        assert await p.locator(".ask-card").count() == 1
        await p.set_viewport_size({"width": 1000, "height": 800})
        await still(p)
        await click(p, ".ask-card [data-choice]")
        sent = await commands(p, "interaction/respond")
        assert len(sent) == 1 and sent[0]["option"] == "execute"
        await receive(p, {"type": "answer", "key": sent[0]["idempotency_key"]})
        assert not await p.locator("article,.ask-card").count()


async def focus(browser, base):
    async with sample(browser, base) as p:
        await click(p, ENTRY)
        await snapshot(p, "e.interactions=[];e.state.subagents[1].started_at='2026-12-05T11:00:00Z'")
        assert (await ids(p, "data-bg-row"))[:2] == ["index", "review"]
        assert await p.locator('[data-bg-row="review"]:focus').count()
        await p.locator('[data-bg-row="ci"]').focus()
        await snapshot(p, "e.interactions=[];bg.tasks.find(x=>x.id==='ci').events=18")
        assert await p.locator('[data-bg-row="ci"]:focus').count()
        row = await p.locator('[data-bg-row="ci"]').locator("..").bounding_box()
        await p.mouse.click(row["x"] + row["width"] - 6, row["y"] + row["height"] / 2)
        await still(p)
        assert await p.locator('[data-bg-detail="ci"]').count()


async def narrow(browser, base):
    async with sample(browser, base, width=360) as p:
        await snapshot(p, "e.state.subagents[1].name='x'.repeat(180);e.state.subagents[1].type='y'.repeat(50)")
        assert await p.locator('[data-agent-card="index"]').evaluate("""x=>{
            const t=x.querySelector('time'), arrow=x.lastElementChild;
            return t.clientWidth>=t.scrollWidth && t.getBoundingClientRect().right<=arrow.getBoundingClientRect().left
                && x.scrollWidth<=x.clientWidth;
        }""")
        await click(p, ENTRY)
        assert (await p.locator(POP).bounding_box())["width"] <= 360
        await key(p, "Escape")
        first = p.locator('[data-turn="0"]')
        rewind = first.get_by_role("button", name="回退到此处", exact=True)
        await first.locator(".rounded-bubble").first.hover()
        assert not await rewind.count()
        # The only later turn is a background wake. Insert a confirmed prompt just before it.
        await snapshot(p, """const [original,wake]=e.turns, user=e.items[0], text='再检查一下索引。';
            const follow={id:'follow-up',pos:wake.pos,initiator:original.initiator,status:'completed',
                started_at:original.ended_at,ended_at:wake.started_at};
            const start=e.items.findIndex(item=>item.turn===wake.id);
            wake.pos+=2;
            for(const item of e.items.slice(start)) item.pos+=2;
            e.turns.splice(1,0,follow);
            e.items.splice(start,0,{...user,id:'follow-up-message',turn:follow.id,pos:follow.pos+1,
                created_at:follow.started_at,fallback:text,body:{...user.body,text}})""")
        assert await p.locator(ENTRY).count() == 1
        await first.locator(".rounded-bubble").first.hover()
        await rewind.click()
        await still(p)
        assert await p.locator(".bottom-area").get_by_role("button", name="回退", exact=True).is_visible()
        assert not await p.locator(ENTRY).count()


CASES = {
    "D160": ("background count, targets, duplicate names, missing names, the outer card and folding ended turns", cards),
    "D161": ("the right panel's nested levels, mail, request attribution, focus and independent drafts", panel),
    "D162": ("a narrow window filling then returning wide, Esc in the composer and interrupting the main session", window),
    "D163": ("background popover positioning, up and down keys, Tab within a row, Return and two levels of Esc", popup),
    "D164": ("a wake turn and a tool row jumping to details, the command, exit code, colored tail and scroll following", task),
    "D165": ("Monitor's latest event, expiry and context menu", monitor),
    "D166": ("Schedule's repeat, source text, once, next run and read-only state", schedule),
    "D167": ("single stop waiting, refusing, cancelling, finishing first and the count", single),
    "D168": ("Stop All's scope, failure and read-only Agent", batch),
    "D169": ("sending to an Agent, queueing, delivery, failure and refusal while running", message),
    "D170": ("unclear attribution, swapping cards, duplicate sends, resend and late receipts", replies),
    "D171": ("questions, forms and plan approvals inside an Agent submit to the original occurrence", kinds),
    "D173": ("only outstanding requests notify, and failed commands open from their own row", notifications),
    "D174": ("scrolling up then switching away and back restores the Agent, draft and position; mutually exclusive with files", history),
    "D175": ("the original message arriving removes the queued row, the card keeps its duration and kind, Stop at the composer's far right", delivery),
    "D176": ("reading an Agent plan in full replaces the details, a narrow window keeps the approval action", plan),
    "D177": ("background reordering and incoming events keep focus, the row end clickable", focus),
    "D178": ("long names at 360 wide don't cover the time, the popover doesn't cross the window, a rewind preview shows no entry", narrow),
}
