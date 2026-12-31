"""Serve the desktop renderer through Vite and wait for Playwright pages to be ready.

Set DESKTOP_URL to reuse a running server, e.g. http://127.0.0.1:5180/.
"""

import contextlib
import os
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

from playwright.async_api import TimeoutError as PlaywrightTimeout

ROOT = Path(__file__).resolve().parents[2]
# A pairing link that reads well; the sample's hub answers it as the dev panel's “Pairing” says (regress.py D95).
PAIR_LINK = "cove://connect?v=1&hub=0190a8f0-0000-7000-8000-000000000005&fp=" + "A" * 43 + "%3D&addr=garage.tail-c3d4.ts.net%3A7443&code=cvt_TEST123"


# Exercise the file picker above the domain limit without allocating gigabytes for the test.
OVERSIZE_FILES = """(() => {
    const picker = document.querySelector("main input[type=file]");
    const files = [["photo.png", "image/png"], ["logs.zip", "application/zip"]].map(([name, type]) =>
        Object.defineProperty(new File([], name, {type, lastModified: 0}), "size", {value: 2 ** 32}));
    Object.defineProperty(picker, "files", {value: files, configurable: true});
    picker.dispatchEvent(new Event("change", {bubbles: true}));
    delete picker.files;
})()"""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_http(url: str, seconds: float = 60) -> None:
    end = time.time() + seconds
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status < 500:
                    return
        except OSError:
            # The loop ends when the server answers; this is the gap between two attempts, not a wait for it
            # to be ready. Without it a refused connection fails instantly and the retry spins hot.
            time.sleep(0.2)  # check-code: allow-wait polling gap between two attempts
    raise SystemExit(f"{url} 没起来")


@contextlib.contextmanager
def desktop_server():
    """Stop only the Vite process started for this run."""
    url = os.environ.get("DESKTOP_URL")
    if url:
        wait_http(url)
        yield url.rstrip("/") + "/"
        return

    port = free_port()
    vite = ROOT / "desktop/node_modules/.bin/vite"
    url = f"http://127.0.0.1:{port}/"
    server = subprocess.Popen(
        # --bypass-lock: a dev server someone left open on 5180 is not ours to stop.
        [str(vite), "--config", "vite.renderer.config.ts", "--port", str(port), "--strictPort", "--bypass-lock"],
        cwd=ROOT / "desktop",
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        wait_http(url)
        yield url
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


# Every finite animation and transition has finished. An endless one (a spinner) never does, so it is skipped:
# waiting for it would hang. A transition that is about to start is registered by the time settled() has
# passed two frames, so it is caught here and not mistaken for "nothing is running".
ANIMATIONS_DONE = """() => document.getAnimations().every((a) => {
  const timing = a.effect && a.effect.getComputedTiming();
  return a.playState !== 'running' || (timing && timing.iterations === Infinity);
})"""

async def freeze_clock(page) -> None:
    # Installation alone follows wall time. Pause before starting any timer under test.
    await page.clock.install(time="2026-01-01T00:00:00Z")
    await page.clock.pause_at("2026-01-01T00:01:00Z")


# Two animation frames: the first callback runs before the next paint, the second after it. React commits
# the update before that paint, so the last action is reflected in the DOM and on screen.
TWO_FRAMES = "() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))"


async def settled(page) -> None:
    """Wait for the previous action to be drawn on screen (two frames later), not on a fixed duration."""
    await page.evaluate(TWO_FRAMES)


async def still(page) -> None:
    """Wait for animations to stop too: push-in, collapse and fades finished, so what is read and captured is the settled look."""
    await settled(page)
    await page.wait_for_function(ANIMATIONS_DONE)


async def hold_hub(pg):
    """Loads the page again with a sample hub that answers when the check says: `hub.hold(op)`, then `hub.go(op, error)`."""

    async def sample(route):
        answer = await route.fetch()
        before = await answer.text()
        body = before
        for now, then in (
            ("const answer = ANSWERS[op];", "const failed = await window.hub.wait(op); if (failed) throw new CoveError(failed); const answer = ANSWERS[op];"),
            ("if (!live) return sample(", "const failed = live ? undefined : await window.hub.wait('targets:' + query); if (failed) throw new CoveError(failed); if (!live) return sample("),
        ):
            body = body.replace(now, then)
        assert body != before, "the sample hub changed: hold its answers another way"
        await route.fulfill(response=answer, body=body)

    await pg.route("**/plugins/sample.ts*", sample)
    await pg.route("**/events/destinations.ts*", sample)
    await pg.add_init_script("""window.hub = { held: {}, hold(op) { this.held[op] = Promise.withResolvers(); },
      async wait(op) { const held = this.held[op]; if (held) { held.asked = true; return held.promise; } },
      go(op, error) { this.held[op].resolve(error); delete this.held[op]; } };""")
    await pg.reload()


async def open_groups(page) -> None:
    """Open every closed process group on screen: their rows are built only while open (components §6 Process group)."""
    closed = page.locator("main [data-group][aria-expanded=false]")
    for _ in range(50):
        if not await closed.count():
            return
        await closed.first.click()
        await still(page)


# A region whose text is the same in two consecutive frames and not empty: whoever was writing into it
# (xterm.js renders the output it was handed in chunks of its own) has stopped.
TEXT_SETTLED = """async (selector) => {
  const el = document.querySelector(selector);
  if (!el) return false;
  const before = el.textContent;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return before.length > 0 && el.textContent === before;
}"""


async def written(page, selector: str) -> None:
    """Wait for an area to stop changing text (the terminal drawing its output in batches)."""
    await page.wait_for_function(TEXT_SETTLED, arg=selector)


async def appeared(page, selector: str, *, gone: bool = False, timeout: float = 3000) -> bool:
    """Wait for an element to appear (gone=True waits for it to be gone), returning after its animation finishes.

    等不到就返回 False，不抛异常：那条检查照常报 FAIL，不会把整轮跑崩。
    """
    try:
        await page.wait_for_selector(selector, state="detached" if gone else "visible", timeout=timeout)
    except PlaywrightTimeout:
        return False
    await still(page)
    return True


async def open_desktop(browser, base: str, query: str = "", width: int = 1280, height: int = 800, scale: int = 1):
    """Desktop: without the dev panel, waiting for React to come up and fonts to load."""
    page = await browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=scale)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    sep = "&" if query else ""
    await page.goto(f"{base}?panel=0{sep}{query}")
    await page.wait_for_function("() => !!window.coveDebug && document.querySelector('#root > *')")
    await page.evaluate("document.fonts.ready")
    page.errors = errors
    return page


ST = "window.coveDebug.state()"
# A one-pixel PNG: an image as the box picks it up.
PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000" "1f15c4890000000d49444154789c6360f8cfc00000030101009c5a3c1c0000000049454e44ae426082")


async def model_menu(page):
    await page.click('main [aria-label="模型"]')
    await still(page)


async def choose_model(page, label):
    await page.get_by_role("menuitem", name=label, exact=True).last.click()
    await still(page)
