"""Check both directions against the browser's real transition events and layout."""

import asyncio
import json

from harness import ROOT, open_desktop, open_groups, settled, still
from projects import ST


WATCH = """() => {
  window.transitions = [];
  const selectors = ['.sidebar-overlay', '.dialog-scrim', '.dialog-popup', '.step-detail', '.jump-fade',
    '.card-stack', '.composer-resize', '.error-in', '.menu-popup'];
  document.addEventListener('transitionrun', e => {
    const el = e.target, sel = selectors.find(s => el.matches(s));
    if (!sel) return;
    const style = getComputedStyle(el), names = style.transitionProperty.split(', '),
      times = style.transitionDuration.split(', '), i = names.indexOf(e.propertyName);
    window.transitions.push([sel, e.propertyName, Math.round(1000 * parseFloat(times[i % times.length]))]);
  });
  document.addEventListener('animationstart', e => {
    if (e.animationName === 'card-leave') window.transitions.push(['.card-leave', 'height', 1000 * parseFloat(getComputedStyle(e.target).animationDuration)]);
  });
}"""


async def events(pg):
    await still(pg)
    return await pg.evaluate("window.transitions.splice(0)")


async def expect(pg, *wanted):
    seen = await events(pg)
    assert all(list(row) in seen for row in wanted), (wanted, seen)


async def fold(browser, base):
    pg = await open_desktop(browser, base, "process=s01", height=600)
    await pg.evaluate(WATCH)
    await pg.evaluate(f"{ST}.openSession('s01')")
    await events(pg)
    took = pg.locator("[data-took]")
    await took.click()
    await expect(pg, (".step-detail", "height", 150), (".step-detail", "opacity", 100))
    # A process group opens like a tool row.
    await pg.locator("main [data-group]").first.click()
    await expect(pg, (".step-detail", "height", 150), (".step-detail", "opacity", 100))
    tool = pg.locator('[data-step="s01/0/0"]')
    await tool.focus()
    await pg.keyboard.press("Enter")
    await expect(pg, (".step-detail", "height", 150))

    async def collapse(row):
        await row.evaluate("e=>e.scrollIntoView({block:'center'})")
        await still(pg)
        top = await row.evaluate("e=>e.getBoundingClientRect().top")
        await row.evaluate("e=>e.click()")
        await expect(pg, (".step-detail", "height", 100), (".step-detail", "opacity", 100))
        after = await row.evaluate("e=>e.getBoundingClientRect().top")
        assert abs(top - after) <= 1, (top, after)

    await collapse(tool)
    await collapse(took)
    await pg.evaluate(f"{ST}.openSession('s04')")
    await still(pg)
    await pg.locator("[data-took]").last.click()
    await still(pg)
    await open_groups(pg)
    think = pg.locator("button[data-think]").first
    await think.focus()
    await pg.keyboard.press("Space")
    await expect(pg, (".step-detail", "height", 150))
    # Returning to an expanded turn restores both levels without replaying their entrance (motion §1).
    await pg.evaluate(f"{ST}.openSession('s01')")
    await events(pg)
    await pg.evaluate(f"{ST}.openSession('s04')")
    restored = await events(pg)
    assert await think.get_attribute("aria-expanded") == "true"
    assert not [event for event in restored if event[0] == ".step-detail"], restored
    await collapse(think)
    await pg.emulate_media(reduced_motion="reduce")
    await think.click()
    await still(pg)
    await think.click()
    assert not await events(pg)
    assert not pg.errors, pg.errors
    await pg.close()


async def panels(browser, base):
    pg = await open_desktop(browser, base, width=900)
    await pg.evaluate(WATCH)
    await pg.get_by_role("button", name="展开侧栏").click()
    await expect(pg, (".sidebar-overlay", "translate", 200))
    await pg.keyboard.press("Escape")
    await expect(pg, (".sidebar-overlay", "translate", 150))
    assert not await pg.locator(".sidebar-overlay").count()
    await pg.keyboard.press("Meta+Backslash")
    await expect(pg, (".sidebar-overlay", "translate", 200))
    await pg.keyboard.press("Meta+Backslash")
    await expect(pg, (".sidebar-overlay", "translate", 150))
    await pg.set_viewport_size({"width": 680, "height": 800})
    await still(pg)
    await pg.get_by_role("button", name="打开导航").first.click()
    await expect(pg, (".sidebar-overlay", "translate", 200))
    await pg.mouse.click(640, 260)
    await expect(pg, (".sidebar-overlay", "translate", 150))
    await pg.set_viewport_size({"width": 1280, "height": 800})
    await still(pg)
    await pg.locator("[data-row-key='g:mbp/notes']").click(button="right")
    await expect(pg, (".menu-popup", "opacity", 150))
    await pg.keyboard.press("Escape")
    await expect(pg, (".menu-popup", "opacity", 100))
    await pg.locator("[data-row-key='g:mbp/notes']").click(button="right")
    await still(pg)
    await pg.get_by_role("menuitem", name="移除项目").click()
    await pg.locator("[data-confirm]").wait_for()
    await expect(pg, (".menu-popup", "opacity", 100), (".dialog-scrim", "opacity", 180), (".dialog-popup", "opacity", 180))
    await pg.keyboard.press("Escape")
    await expect(pg, (".dialog-scrim", "opacity", 120), (".dialog-popup", "opacity", 120))
    await pg.evaluate(f"{ST}.openSession('s04')")
    await still(pg)
    await pg.locator(".conversation-scroll").evaluate("e=>e.scrollTop=0")
    await pg.locator("[data-jump]").wait_for()
    await expect(pg, (".jump-fade", "opacity", 150))
    await pg.locator("[data-jump]").click()
    await expect(pg, (".jump-fade", "opacity", 100))
    assert not await pg.locator("[data-jump]").count()
    assert not pg.errors, pg.errors
    await pg.close()


async def bottom(browser, base):
    pg = await open_desktop(browser, base)
    await pg.evaluate(WATCH)
    await pg.evaluate(f"{ST}.openSession('s10')")
    assert not await events(pg)
    # A remote change, without clicking a local answer.
    await pg.evaluate(f"{ST}.simulate('s10','running')")
    await expect(pg, (".card-leave", "height", 150))
    await pg.evaluate(f"{ST}.simulate('s10','asking')")
    await expect(pg, (".card-stack", "height", 200), (".card-stack", "opacity", 200), (".card-stack", "translate", 200))
    await pg.locator(".ask-card [data-choice]").first.focus()
    await pg.keyboard.press("Enter")
    await expect(pg, (".card-leave", "height", 150))
    await pg.evaluate(f"{ST}.openSession('s15')")
    await events(pg)
    field = pg.get_by_label("保留旧版本")
    await field.fill("12")
    await expect(pg, (".error-in", "opacity", 150))
    await field.fill("5")
    await expect(pg, (".error-in", "height", 100), (".error-in", "opacity", 100))
    await pg.evaluate(f"{ST}.openSession('s04')")
    await events(pg)
    draft = pg.locator("main textarea.grow-field")
    await draft.fill("first\nsecond")
    assert not await events(pg)
    await pg.evaluate(f"{ST}.setConnection('machine')")
    await pg.locator(".composer-block [data-strip]").wait_for()
    await expect(pg, (".composer-resize", "height", 100))
    await pg.evaluate(f"{ST}.setConnection('sample')")
    await expect(pg, (".composer-resize", "height", 150))
    assert await draft.input_value() == "first\nsecond"
    await pg.emulate_media(reduced_motion="reduce")
    await pg.evaluate(f"{ST}.openSession('s10')")
    await still(pg)
    await pg.evaluate(f"{ST}.simulate('s10','running')")
    await still(pg)
    await pg.evaluate(f"{ST}.simulate('s10','asking')")
    assert not await events(pg)
    assert await pg.locator(".ask-card").count() == 1
    assert not pg.errors, pg.errors
    await pg.close()


async def reverse(browser, base):
    pg = await open_desktop(browser, base, width=900)
    await pg.evaluate(f"{ST}.openSession('s04')")
    await still(pg)
    # Drive the animation clock to an intermediate value. Reversing must reuse this exact element.
    async def turn_back(selector, prop, close, reopen):
        result = await asyncio.wait_for(pg.evaluate("""async ([selector, prop, close, reopen]) => {
          const el = document.querySelector(selector);
          const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const transition = () => el.getAnimations().find(a => a.transitionProperty === prop);
          const value = () => getComputedStyle(el)[prop];
          const start = value();
          const trigger = (action) => {
            if (action === 'open' || action === 'close') window.coveDebug.state().setSidebar(action === 'open' ? 'overlay' : 'rail');
            else if (action === 'end' || action === 'top') {
              const sc = document.querySelector('.conversation-scroll');
              sc.scrollTop = action === 'top' ? 0 : sc.scrollHeight;
              sc.dispatchEvent(new Event('scroll'));
            } else document.querySelector(action).click();
          };
          // Scroll events can reach React after the next frame. Start measuring when Presence
          // actually changes the original node, before its short exit can finish.
          const toggle = (action) => new Promise(resolve => {
            const observer = new MutationObserver(() => {
              observer.disconnect();
              resolve(transition());
            });
            observer.observe(el, {attributes: true, attributeFilter: ['inert']});
            trigger(action);
          });
          const a = await toggle(close);
          if (!a) return [false, start, value()];
          a.pause();
          await a.ready;
          a.currentTime = a.effect.getTiming().duration / 2;
          await frame();
          const halfway = value();
          const b = await toggle(reopen);
          if (!b || b === a) return [false, start, halfway];
          b.pause();
          await b.ready;
          b.currentTime = 0;
          await frame();
          const reversed = value();
          b.finish();
          return [el === document.querySelector(selector), start, halfway, reversed];
        }""", [selector, prop, close, reopen]), timeout=5)
        assert result[0] and result[1] != result[2] and result[2] == result[3], result
        await still(pg)
        assert not await pg.locator(selector).evaluate("e=>e.inert")

    await pg.evaluate(f"{ST}.setSidebar('overlay')")
    await still(pg)
    await turn_back(".sidebar-overlay", "translate", "close", "open")
    await pg.evaluate(f"{ST}.setSidebar('rail')")
    await still(pg)
    await pg.locator(".conversation-scroll").evaluate("e=>e.scrollTop=0")
    await pg.locator("[data-jump]").wait_for()
    await still(pg)
    await turn_back(".jump-fade", "opacity", "end", "top")
    await pg.locator("[data-took]").first.click()
    await still(pg)
    await turn_back(".step-detail", "height", "[data-took]", "[data-took]")
    assert not pg.errors, pg.errors
    await pg.close()


SPIN_SAMPLE = """(selector) => new Promise(resolve => requestAnimationFrame(() => {
  const nodes = [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length > 0);
  resolve(nodes.map(el => {
    const anims = el.getAnimations();
    const spin = anims.find(a => a.animationName === 'spin');
    const timing = spin?.effect?.getComputedTiming();
    const style = getComputedStyle(el);
    return {
      anims: anims.length,
      startTime: spin ? spin.startTime : null,
      duration: timing ? Math.round(timing.duration) : null,
      progress: timing ? timing.progress : null,
      pose: style.transform !== 'none' ? style.transform : style.rotate,
    };
  }));
}))"""


async def spin_sync(browser, base):
    """Every running spinner (and the reconnect spinner) shares one clock phase across late mounts, repository folding, menus, filter, virtual scroll, tasks, and Reduce Motion."""
    spin_ms = json.loads((ROOT / "design/tokens/tokens.json").read_text())["duration"]["spin"]
    spinners = '.dot[data-attention="working"], .dot[data-result="running"]'

    async def frames(pg, n=8):
        await pg.evaluate(
            "(n) => new Promise(resolve => { const step = () => (--n <= 0 ? resolve(true) : requestAnimationFrame(step)); requestAnimationFrame(step); })",
            n,
        )

    async def assert_in_step(pg, minimum, selector=spinners):
        items = await pg.evaluate(SPIN_SAMPLE, selector)
        assert len(items) >= minimum, (minimum, items)
        assert all(i["anims"] == 1 and i["duration"] == spin_ms for i in items), items
        starts = {i["startTime"] for i in items}
        assert len(starts) == 1 and next(iter(starts)) is not None, items
        poses = {i["pose"] for i in items}
        assert len(poses) == 1 and next(iter(poses)) not in ("", "none"), items
        progresses = [i["progress"] for i in items]
        assert max(progresses) - min(progresses) < 1e-6, items
        return items

    pg = await open_desktop(browser, base, "theme=dark")
    await settled(pg)
    # Start a second and third running row right away, then advance several frames so the document clock moves on
    # before mounting a brand-new spinner (terminal s02 idle -> running) and transitioning an existing dot (s04 done -> running).
    await pg.evaluate("window.coveDebug.simulate('s01', 'running'); window.coveDebug.simulate('s05', 'running')")
    await settled(pg)
    await assert_in_step(pg, 3, '.tree-scroll .dot[data-attention="working"]')

    await frames(pg, 8)
    await pg.evaluate("window.coveDebug.simulate('s02', 'running'); window.coveDebug.simulate('s04', 'running')")
    await assert_in_step(pg, 5, '.tree-scroll .dot[data-attention="working"]')

    # Folding a repository mounts its row's running spinner later (its most urgent session, s05);
    # unfolding remounts its session row later.
    await frames(pg, 6)
    repo = pg.locator("#session-tree [data-row-key='g:mbp/harbor']")
    await repo.click()
    await frames(pg, 6)
    await pg.mouse.move(0, 0)
    await settled(pg)
    assert await repo.locator('.dot[data-attention="working"]').count() == 1
    await assert_in_step(pg, 5, '.tree-scroll .dot[data-attention="working"]')
    await frames(pg, 6)
    await repo.click()
    await pg.mouse.move(0, 0)
    await settled(pg)
    await assert_in_step(pg, 5, '.tree-scroll .dot[data-attention="working"]')

    # Reordering a project containing a running session (s05 under mbp/harbor) keeps all spinners in step.
    await frames(pg, 6)
    await pg.locator("[data-row-key='g:mbp/harbor'] + fieldset").get_by_role("button", name="上移", exact=True).evaluate("b => b.click()")
    await still(pg)
    await assert_in_step(pg, 5, '.tree-scroll .dot[data-attention="working"]')

    # Opening the new-session project menu mounts running worktree spinners inside the menu portal;
    # typing filters into ProjectFilter, mounting filtered running dots later.
    await frames(pg, 6)
    await pg.evaluate(f"{ST}.newSession(null)")
    await still(pg)
    await pg.locator("main [aria-label='项目']").click()
    await still(pg)
    await pg.get_by_role("menuitem", name="harbor").first.hover()
    await pg.locator('.menu-popup .dot[data-attention="working"]').first.wait_for()
    assert await pg.locator('.menu-popup .dot[data-attention="working"]').count() >= 1
    await assert_in_step(pg, 6)
    await frames(pg, 6)
    await pg.keyboard.type("har")
    await still(pg)
    assert await pg.locator('.menu-popup .dot[data-attention="working"]').count() >= 1
    await assert_in_step(pg, 6)
    await pg.keyboard.press("Escape")
    await pg.keyboard.press("Escape")
    await still(pg)

    # Reconnect spinner (.spin) mounted later when the default device goes offline shares the same phase as sidebar spinners.
    await frames(pg, 6)
    await pg.evaluate(f"{ST}.setConnection('machine')")
    await pg.locator("main .spin").wait_for()
    assert await pg.locator("main .spin").count() == 1
    await assert_in_step(pg, 2, f"{spinners}, .spin")
    await pg.evaluate(f"{ST}.setConnection('sample')")
    await still(pg)

    # Reduce Motion stops every running spinner as a still arc; turning it back off resumes them all in step.
    await pg.emulate_media(reduced_motion="reduce")
    await settled(pg)
    stopped = await pg.evaluate(SPIN_SAMPLE, '.tree-scroll .dot[data-attention="working"]')
    assert len(stopped) >= 5 and all(i["anims"] == 0 and i["pose"] == "none" for i in stopped), stopped
    await frames(pg, 6)
    await pg.emulate_media(reduced_motion="no-preference")
    # Nothing mounts here: the browser restarts the animations itself and the app aligns them once they have started, which a busy machine delays.
    await pg.evaluate("""async (selector) => {
      await new Promise(requestAnimationFrame);
      await Promise.all([...document.querySelectorAll(selector)].flatMap((el) => el.getAnimations()).map((a) => a.ready));
    }""", '.tree-scroll .dot[data-attention="working"]')
    await settled(pg)
    await assert_in_step(pg, 5, '.tree-scroll .dot[data-attention="working"]')

    # A running automation's dot turns in step with the sessions', in the list and in its page's runs.
    await frames(pg, 6)
    await pg.evaluate(f"{ST}.setModule('tasks')")
    await settled(pg)
    await frames(pg, 6)
    await assert_in_step(pg, 1, '[data-task-row] .dot[data-attention="working"]')
    await pg.locator("[data-task-row=t2] > button").click()
    await settled(pg)
    await assert_in_step(pg, 2, '[data-task-row] .dot[data-attention="working"], .dot[data-result="running"]')
    assert not pg.errors, pg.errors
    await pg.close()

    # Virtualized scrolling mounts lower running rows later; they must join in step with earlier rows.
    worst = await open_desktop(browser, base, "theme=dark&data=worst", height=480)
    await settled(worst)
    await frames(worst, 8)
    await worst.evaluate("(() => { const el = document.querySelector('.tree-scroll'); el.scrollTop = Math.round(el.scrollHeight / 2); })()")
    await settled(worst)
    await assert_in_step(worst, 2, '.tree-scroll .dot[data-attention="working"]')
    assert not worst.errors, worst.errors
    await worst.close()
