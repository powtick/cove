"""File edits, save failures and leaving a file with a draft (design/files.md §2)."""

from file_session import COPY, D_FILE, EDITOR, FILE, PANEL, change, editor, log, session, writes
from harness import ST, settled, still

SAME_PRESS_MS = 100  # flows.md, keyboard and native menu deduplication


async def desktop_editor(browser, base):
    async with session(browser, base) as p:
        errors = []
        p.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        version = await editor(p)
        actions = await log(p)
        assert [(x["action"], x["path"]) for x in actions[-3:]] == [(op, FILE) for op in ("fs/read", "fs/git_diff", "fs/watch")]
        await p.locator(".cm-git .git-mod").first.click()
        await p.locator("[data-hunk] .diff-scroll").wait_for()
        assert "Full jitter" in await p.locator("[data-hunk]").inner_text()
        await p.locator(EDITOR).focus()
        await p.keyboard.press("Escape")
        await p.locator("[data-hunk]").wait_for(state="detached")
        assert not errors, errors
        assert await log(p) == actions
        await change(p)
        assert not await writes(p)
        await p.keyboard.press("Meta+KeyS")
        await settled(p)
        assert await writes(p) == [(FILE, version)]
        assert (await log(p))[-1]["action"] == "fs/git_status" and not await p.locator("[data-dirty]").count()
        await p.evaluate(f"window.coveDebug.changeOnDisk('mini', '{FILE}', ['fetched'])")
        await p.locator(".cm-line", has_text="fetched").wait_for()
        assert len(await log(p, "fs/read")) == 2
        assert not await p.locator("[data-dirty]").count() and await writes(p) == [(FILE, version)]


async def desktop_conflict(browser, base):
    async with session(browser, base) as p:
        version = await editor(p)
        await change(p)
        await p.evaluate(f"window.coveDebug.changeOnDisk('mini','{FILE}',['other'])")
        assert await p.locator(EDITOR).inner_text() == "local"
        # Each distinct shortcut must reach the save handler.
        await p.clock.install(time="2026-01-01T00:00:00Z")
        await p.keyboard.press("Meta+KeyS")
        await p.locator("[data-conflict]").wait_for()
        await p.clock.fast_forward(SAME_PRESS_MS)
        await p.keyboard.press("Meta+KeyS")
        new = await p.evaluate(D_FILE + ".conflict")
        assert new and new != version and await writes(p) == [(FILE, version)]
        await p.get_by_role("button", name="仍然覆盖").click()
        assert await writes(p) == [(FILE, version), (FILE, new)]
        await change(p, "again")
        await p.evaluate(f"window.coveDebug.changeOnDisk('mini','{FILE}',['external'])")
        await p.clock.fast_forward(SAME_PRESS_MS)
        await p.keyboard.press("Meta+KeyS")
        await p.get_by_role("button", name="另存为副本").click()
        saved = await writes(p)
        assert len(saved) == 4 and saved[3] == (COPY, None), saved
        assert await p.evaluate(D_FILE + ".path") == COPY and "again" in await p.locator(EDITOR).inner_text()


async def desktop_leave(browser, base):
    async with session(browser, base) as p:
        await editor(p)
        await change(p, "keep me")
        await p.evaluate(f"{ST}.openSession('s04')")
        await settled(p)
        assert not await p.locator("[data-confirm],[data-file-panel]").count()
        await p.evaluate(f"{ST}.openSession('s01')")
        assert "keep me" in await p.locator(EDITOR).inner_text()
        await p.get_by_role("button", name="返回文件夹").click()
        await still(p)
        assert await p.evaluate("document.activeElement.textContent") == "取消"
        await p.keyboard.press("Escape")
        await p.locator("[data-confirm]").wait_for(state="detached")
        assert "keep me" in await p.locator(EDITOR).inner_text()
        await p.keyboard.press("Meta+Alt+KeyB")
        await p.get_by_role("button", name="不保存").click()
        await p.locator("[data-confirm]").wait_for(state="detached")
        assert not await p.locator(PANEL).count() and not await writes(p)
        await p.get_by_role("button", name="文件", exact=True).click()
        assert "keep me" not in await p.locator(EDITOR).inner_text()


async def discard_dialog(p):
    await p.get_by_role("button", name="返回文件夹").click()
    dialog = p.locator("[data-confirm]")
    await dialog.wait_for()
    assert sorted(await dialog.get_by_role("button").all_text_contents()) == ["不保存", "取消"]
    # The popup can be visible one frame before Base UI moves focus into it.
    assert await dialog.locator("button:focus").inner_text() == "取消"
    return dialog


async def offline(browser, base):
    async with session(browser, base, width=600) as p:
        await editor(p)
        await change(p)
        await p.evaluate(ST + ".setConnection('machine')")
        await p.locator(f"{PANEL} .opacity-unsent").wait_for()
        dialog = await discard_dialog(p)
        await p.keyboard.press("Escape")
        await dialog.wait_for(state="detached")
        await p.keyboard.press("Meta+KeyS")
        await settled(p)
        error = p.locator(f"{PANEL} header + * [role=alert]")
        assert await error.all_text_contents() == ["无法连接设备，文件未保存"]
        assert not await p.locator("[data-confirm]").count() and not await writes(p)
        await p.evaluate(ST + ".setConnection('sample')")
        await error.wait_for(state="detached")
        assert await p.locator(EDITOR).inner_text() == "local"
        await p.evaluate(ST + ".setConnection('machine')")
        await p.locator(f"{PANEL} .opacity-unsent").wait_for()
        dialog = await discard_dialog(p)
        await dialog.get_by_role("button", name="不保存").click()
        await p.locator("[data-file-tree]").wait_for()
        assert not await writes(p)


async def oversize(browser, base):
    async with session(browser, base) as p:
        version = await editor(p)
        # A device reporting a smaller limit. The draft exceeds it in bytes only.
        await p.evaluate("""async () => {
            const {setFile} = await import('/src/files/panels.ts');
            setFile("s01", {limit: 1024 ** 2});
        }""")
        line = "界" * 512 + "\n"
        await change(p, line * (1024**2 // len(line.encode()) + 1))
        dialog = await discard_dialog(p)
        await p.keyboard.press("Escape")
        await dialog.wait_for(state="detached")
        assert not await writes(p)
        await p.keyboard.press("Meta+KeyS")
        await settled(p)
        assert await writes(p) == [(FILE, version)]
        error = p.locator(f"{PANEL} header + * [role=alert]")
        assert await error.all_text_contents() == ["文件过大，无法保存"]
        assert not await p.locator("[data-confirm]").count() and await p.locator("[data-dirty]").count()
        dialog = await discard_dialog(p)
        await p.keyboard.press("Escape")
        await dialog.wait_for(state="detached")
        await change(p, "short")
        await error.wait_for(state="detached")
        await p.get_by_role("button", name="返回文件夹").click()
        await p.get_by_role("button", name="保存", exact=True).click()
        await p.locator("[data-file-tree]").wait_for()
        assert await writes(p) == [(FILE, version)] * 2


async def conflicted_leave(browser, base):
    async with session(browser, base) as p:
        version = await editor(p)
        await change(p)
        await p.evaluate(f"window.coveDebug.changeOnDisk('mini','{FILE}',['external'])")
        await p.keyboard.press("Meta+KeyS")
        await p.locator("[data-conflict]").wait_for()
        dialog = await discard_dialog(p)
        await dialog.get_by_role("button", name="取消").click()
        await dialog.wait_for(state="detached")
        assert await p.locator("[data-conflict] button").count() == 3
        assert await p.locator(EDITOR).inner_text() == "local" and await writes(p) == [(FILE, version)]
