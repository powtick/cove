"""Human-readable agent names and stable ids in the actions sent to the hub."""

from harness import ST, open_desktop, still


async def desktop(browser, base):
    for lang in ("zh", "en"):
        page = await open_desktop(browser, base, f"theme=light&lang={lang}")
        try:
            await page.evaluate(f"{ST}.openSession('s04')")
            await still(page)
            await page.evaluate("""[...document.querySelectorAll('main button[aria-expanded=false]')]
                .filter(b => /用时|Worked for/.test(b.textContent)).forEach(b => b.click())""")
            receipt = page.locator("main [data-created='s15']")
            assert "Antigravity" in await receipt.inner_text()
            await receipt.locator("[data-peer]").click()
            row = page.locator("#session-tree [data-row-key='s:s15'][aria-selected=true]")
            assert "Antigravity" in await row.get_attribute("aria-label")

            await page.evaluate(f"{ST}.openSession('s10')")
            await still(page)
            await page.evaluate(f"{ST}.newSession(null)")
            label = "Agent" if lang == "en" else "agent"
            pill = page.locator(f'main [aria-label="{label}"]')
            await pill.click()
            await page.get_by_role("menuitem", name="Antigravity").click()
            draft = page.locator("main textarea").first
            await draft.fill("Check")
            await draft.press("Enter")
            await still(page)
            assert await page.evaluate("window.coveDebug.log().filter(x => x.action === 'create').map(x => x.agent)") == ["agy"]
            await page.evaluate(f"{ST}.newSession({{kind:'project', machine:'build-01', repo:'fieldnotes'}})")
            await still(page)
            assert "Antigravity" in await page.locator("main").inner_text()
            await pill.click()
            await page.get_by_role("menuitem", name="Codex").wait_for()
            assert await page.get_by_role("menuitem", name="Antigravity").count() == 0
            assert not page.errors, page.errors
        finally:
            await page.close()

    page = await open_desktop(browser, base, "theme=dark&module=devices")
    try:
        card = page.locator("[data-card='node:mbp']")
        assert "Antigravity" in await card.get_attribute("aria-description")
        assert await card.locator("[data-agent='agy']").first.get_attribute("title") == "Antigravity"
        assert not page.errors, page.errors
    finally:
        await page.close()
