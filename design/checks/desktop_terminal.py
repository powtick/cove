"""Terminal grid in physical pixels and in-place theme changes (components §10)."""

from harness import ST, open_desktop, still, written

GRID = """() => {
  const face = document.querySelector('.terminal-face');
  const rows = face.querySelector('.xterm-rows');
  const style = getComputedStyle(rows.querySelector("span:not(.xterm-bold)"));
  const screen = face.querySelector('.xterm-screen').getBoundingClientRect();
  const outer = face.getBoundingClientRect();
  const host = face.querySelector('[data-terminal]').getBoundingClientRect();
  const frame = [...rows.children].filter(r => /^[╭│╰]/.test(r.textContent));
  const widths = frame.map(r => [...r.children].reduce((w, c) => w + c.getBoundingClientRect().width, 0));
  const physical = n => Math.round(n * devicePixelRatio);
  return {
    cell: [physical(widths[0] / frame[0].textContent.length), physical(screen.height / rows.childElementCount)],
    frame: widths.map(Math.round),
    padding: [host.left - outer.left, outer.right - host.right, host.top - outer.top, outer.bottom - host.bottom],
    extra: [screen.top - host.top, host.bottom - screen.bottom],
    font: [style.fontFamily, style.fontSize, style.fontWeight],
    colors: [getComputedStyle(face).backgroundColor, getComputedStyle(face.querySelector('.xterm-viewport')).backgroundColor],
  };
}"""


async def grid(browser, base):
    for scale, cell in [(1, [8, 18]), (2, [17, 37])]:
        page = await open_desktop(browser, base, scale=scale)
        try:
            await page.evaluate(f"{ST}.openSession('s04', 'terminal')")
            await page.wait_for_selector(".xterm-rows")
            await written(page, ".xterm-rows")
            screen = await page.query_selector(".xterm-screen")
            for theme, bg in [("dark", "rgb(23, 25, 29)"), ("light", "rgb(255, 255, 255)")]:
                await page.evaluate(f"{ST}.setTheme('{theme}')")
                await still(page)
                g = await page.evaluate(GRID)
                assert g["cell"] == cell and g["colors"] == [bg, bg], (scale, theme, g)
                assert "JetBrains Mono" in g["font"][0] and g["font"][1:] == ["14px", "500"], g
                assert g["padding"] == [6, 6, 18, 18], g
                top, bottom = g["extra"]
                assert abs(top - bottom) <= 1 and 0 <= top + bottom < cell[1] / scale + 1, g
                assert len(g["frame"]) == 3 and max(g["frame"]) - min(g["frame"]) <= 2, g
                assert await screen.evaluate("s => s.isConnected")
            assert not page.errors, page.errors
        finally:
            await page.close()
