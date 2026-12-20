"""Conversation geometry and the two surfaces at the foot of the desktop window."""

from harness import open_desktop, still
from projects import ST


async def typography(browser, base):
    pg = await open_desktop(browser, base)
    size = """(e, pseudo) => { const s = getComputedStyle(e, pseudo); return [s.fontSize, s.lineHeight] }"""

    async def check_composer(*pills):
        field = pg.locator("main textarea.grow-field")
        assert await field.evaluate(size, "::placeholder") == ["15px", "25px"]
        await field.fill("核对字号")
        assert await field.evaluate(size) == ["15px", "25px"]
        for name in pills:
            label = pg.locator(f'main [aria-label="{name}"] span.rounded-pill > span:last-of-type')
            actual = await label.evaluate(size)
            assert actual == ["13px", "18px"], (name, actual)

    await pg.evaluate(f"{ST}.newSession(null)")
    await still(pg)
    await check_composer("权限", "agent", "模型")
    await pg.evaluate(f"{ST}.openSession('s04')")
    await still(pg)
    await check_composer("权限", "模型")
    prompt = pg.locator("[data-prompt]").first
    bubble = prompt.locator(".text-chat")
    assert await bubble.evaluate(size) == ["15px", "25px"]
    metrics = """() => {
        const p = document.querySelector('[data-prompt]'), t = p.closest('[data-turn]'),
          box = e => e.getBoundingClientRect(), gap = e => box(e.nextElementSibling).top - box(e).bottom,
          copy = box(t.querySelector('[data-copy-reply]')), block = box(p.parentElement);
        return [gap(p), gap(t), getComputedStyle(p.parentElement).rowGap, copy.left-block.left,
          copy.top-block.bottom, copy.height <= 40]
    }"""
    before = await pg.evaluate(metrics)
    assert before == [20, 40, "16px", 0, 0, True], before
    # A change card and an operation can follow the reply. Crossing them must not hide its copy button.
    turn = pg.locator("[data-turn='0']")
    copy = turn.locator("[data-copy-reply]")
    await turn.locator(".md").first.hover()
    assert await copy.evaluate("e=>getComputedStyle(e).opacity") == "1"
    await turn.locator("[data-op]").last.hover()
    assert await copy.evaluate("e=>getComputedStyle(e).opacity") == "1"
    await copy.locator("button").hover()
    assert await copy.evaluate("e=>getComputedStyle(e).opacity") == "1"
    await pg.mouse.move(0, 0)
    await copy.locator("button").focus()
    assert await copy.evaluate("e=>getComputedStyle(e).opacity") == "1"
    actions = prompt.locator("[data-message-actions]")
    await bubble.hover()
    await still(pg)
    aligned = """e => {
        const box = n => n.getBoundingClientRect(), b = box(e.closest('.message-line').querySelector('.text-chat')),
          buttons = [...e.querySelectorAll('button')].map(box);
        return getComputedStyle(e).opacity === "1" && buttons.length === 3 &&
          buttons.every(r => r.left >= box(e).left && r.right <= b.left && r.bottom === b.bottom);
    }"""
    assert await actions.evaluate(aligned)
    positions = """e => {
        const edge = e.closest('.message-line').querySelector('.text-chat').getBoundingClientRect().left;
        return [...e.querySelectorAll('button')].map(b => [b.ariaLabel, b.getBoundingClientRect().left - edge]);
    }"""
    buttons = await actions.evaluate(positions)
    assert [label for label, _ in buttons] == ["复制", "从此处分叉", "回退到此处"], buttons
    assert buttons[0][1] < buttons[1][1] < buttons[2][1], buttons
    await pg.mouse.move(0, 0)
    await actions.locator("button").first.focus()
    await pg.keyboard.press("Tab")
    assert await actions.evaluate(aligned)
    assert await pg.evaluate(metrics) == before
    await pg.set_viewport_size({"width": 480, "height": 780})
    await still(pg)
    await bubble.hover()
    await still(pg)
    assert await actions.evaluate(aligned)
    assert await actions.evaluate("e => e.querySelector('time').getBoundingClientRect().bottom <= e.getBoundingClientRect().top")
    # The group is right-aligned. Hiding Rewind must leave Fork in the same slot next to this bubble.
    compact = await actions.evaluate(positions)
    await pg.evaluate("window.coveDebug.simulate('s04', 'running')")
    await still(pg)
    running = await actions.evaluate(positions)
    assert running == compact[:2], (compact, running)
    assert not pg.errors, pg.errors
    await pg.close()

    pg = await open_desktop(browser, base, "module=tasks")
    pg.set_default_timeout(5000)
    await pg.get_by_role("button", name="新建定时任务").first.click()
    await still(pg)
    first = pg.get_by_label("第一条消息", exact=True)
    await first.fill("核对操作字号")
    assert await first.evaluate(size) == ["15px", "25px"]
    await pg.get_by_role("radio", name="发送到已有会话").click()
    await still(pg)
    message = pg.get_by_label("消息", exact=True)
    assert await message.input_value() == "核对操作字号"
    assert await message.evaluate(size) == ["15px", "25px"]
    assert not pg.errors, pg.errors
    await pg.close()


async def column(browser, base):
    pg = await open_desktop(browser, base, width=400)
    await pg.evaluate(f"{ST}.openSession('s04')")
    edges = """() => {
        const column = document.querySelector('main .conversation-scroll');
        const body = column.querySelector('[data-turn]').getBoundingClientRect();
        const dock = document.querySelector('main .bottom-area').getBoundingClientRect();
        return [body.left - dock.left, dock.right - body.right, column.scrollWidth - column.clientWidth];
    }"""
    for width in (400, 360, 680, 1280):
        await pg.set_viewport_size({"width": width, "height": 800})
        await still(pg)
        delta = await pg.evaluate(edges)
        assert delta == [0, 0, 0], (width, delta)
    assert not pg.errors, pg.errors
    await pg.close()


async def preview(browser, base):
    pg = await open_desktop(browser, base)
    await pg.evaluate(f"{ST}.openSession('s07')")
    await still(pg)
    turn = pg.locator('[data-turn="0"]')
    copy = turn.locator("[data-copy-reply]")
    placement = """turn => {
        const mark = turn.nextElementSibling, copy = turn.querySelector('[data-copy-reply]');
        const top = mark.getBoundingClientRect().top;
        return [mark.innerText, top - turn.getBoundingClientRect().bottom,
                getComputedStyle(copy).opacity, copy.getBoundingClientRect().bottom <= top];
    }"""
    for action in ("从此处分叉", "回退到此处"):
        await turn.locator(".rounded-bubble").hover()
        await turn.get_by_role("button", name=action).click()
        await still(pg)
        await copy.locator("..").hover()
        hovered = await turn.evaluate(placement)
        await pg.mouse.move(0, 0)
        await copy.locator("button").focus()
        focused = await turn.evaluate(placement)
        assert hovered == focused == [action, 40, "1", True], (hovered, focused)
        await pg.locator(".bottom-area").get_by_role("button", name="取消").click()
        await still(pg)
    assert not pg.errors, pg.errors
    await pg.close()


async def cards(browser, base):
    for theme in ("dark", "light"):
        pg = await open_desktop(browser, base, f"theme={theme}")
        await pg.evaluate(f"{ST}.openSession('s15')")
        await still(pg)
        shadows = """([card, composer]) => {
            const style = e => getComputedStyle(e), probe = document.createElement('div');
            document.body.append(probe);
            function matches(selector, name) {
                const el = document.querySelector(selector);
                if (!name) return !el;
                probe.style.boxShadow = 'var(--shadow-' + name + ')';
                return style(el).boxShadow.endsWith(style(probe).boxShadow);
            }
            const ok = matches('.ask-card', card) && matches('.composer-block', composer);
            probe.remove();
            return ok;
        }"""
        first = pg.locator(".fields-scroll input").first
        await first.focus()
        assert await pg.evaluate(shadows, ["dock-pair", "dock-rest"])
        assert await first.evaluate("e => getComputedStyle(e).boxShadow !== 'none'")
        await pg.locator(".composer-block textarea").focus()
        assert await pg.evaluate(shadows, ["dock-rest", "dock-pair"])
        await pg.evaluate("document.activeElement.blur()")
        assert await pg.evaluate(shadows, ["dock-pair", "dock-rest"])
        assert await pg.evaluate("""() => {
            const fields = document.querySelector('.fields-scroll');
            const probe = document.createElement('div');
            fields.append(probe);
            probe.style.background = 'var(--color-fill)';
            const fill = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return getComputedStyle(fields).rowGap === '16px' &&
                [...fields.querySelectorAll('input:not([type=checkbox]), [role=radiogroup]')].every(e => {
                    const s = getComputedStyle(e);
                    return getComputedStyle(e.parentElement).rowGap === '4px' &&
                      (e.tagName !== 'INPUT' ? s.paddingTop === '0px' :
                        s.backgroundColor === fill && s.boxShadow === 'none' && s.borderRadius === s.getPropertyValue('--radius-field').trim());
                });
        }"""
        )
        await pg.evaluate(f"{ST}.openSession('s04')")
        await still(pg)
        assert await pg.evaluate(shadows, [None, "dock"])
        assert not pg.errors, pg.errors
        await pg.close()
