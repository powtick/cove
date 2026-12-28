"""In-app client update controls, dots, outdated-domain actions and pairing handoff."""

from harness import PAIR_LINK, open_desktop, still


async def about_states(browser, base):
    # Opening About triggers check(); all UpdateState variants render cleanly across themes, languages and widths.
    for query, width, lang in (
        ("module=settings&update=available&theme=dark", 1280, "zh"),
        ("module=settings&update=available&theme=light&lang=en", 400, "en"),
    ):
        async with await open_desktop(browser, base, query, width=width) as pg:
            await pg.evaluate("""() => {
              window.__updateChecks = 0;
              const orig = window.coveDebug.update.check.bind(window.coveDebug.update);
              window.coveDebug.update.check = async () => { window.__updateChecks += 1; return orig(); };
            }""")
            await pg.locator('[data-settings-nav="about"]').click(timeout=5000)
            await still(pg)
            assert await pg.evaluate("window.__updateChecks") >= 1

            ctrl = pg.locator("[data-app-update]")
            assert await ctrl.get_attribute("data-app-update") == "available"
            btn = ctrl.get_by_role("button")
            expected_to = "更新到 0.2.1" if lang == "zh" else "Update to 0.2.1"
            assert await btn.inner_text() == expected_to

            # Clicking Update starts the simulated download at 42%.
            await btn.click()
            await still(pg)
            assert await ctrl.get_attribute("data-app-update") == "downloading"
            expected_dl = "正在下载 42%" if lang == "zh" else "Downloading 42%"
            assert await ctrl.inner_text() == expected_dl

            # Preparing state.
            await pg.evaluate("window.coveDebug.update.set({ kind: 'preparing', required: false })")
            await still(pg)
            assert await ctrl.get_attribute("data-app-update") == "preparing"
            assert await ctrl.inner_text() == ("正在准备" if lang == "zh" else "Preparing")

            # Ready state and Restart action.
            await pg.evaluate("window.coveDebug.update.set({ kind: 'ready', version: '0.2.1', required: false })")
            await still(pg)
            assert await ctrl.get_attribute("data-app-update") == "ready"
            restart_btn = ctrl.get_by_role("button")
            assert await restart_btn.inner_text() == ("重启以完成更新" if lang == "zh" else "Restart to finish updating")
            await restart_btn.click()
            await still(pg)
            assert await ctrl.count() == 0

            # Failed (generic download) -> Retry starts download again.
            await pg.evaluate("window.coveDebug.update.set({ kind: 'failed', reason: 'download', required: false })")
            await still(pg)
            assert await ctrl.get_attribute("data-app-update") == "failed"
            assert await ctrl.get_attribute("data-update-reason") == "download"
            alert = ctrl.locator('[role="alert"]')
            assert await alert.inner_text() == ("无法下载更新" if lang == "zh" else "Couldn't download the update")
            assert await alert.evaluate("el => getComputedStyle(el).userSelect !== 'none'")
            await ctrl.get_by_role("button", name="重试" if lang == "zh" else "Retry").click()
            await still(pg)
            assert await ctrl.get_attribute("data-app-update") == "downloading"

            # Failed (move_to_applications) shows dedicated Applications message without horizontal overflow.
            await pg.evaluate("window.coveDebug.update.set({ kind: 'failed', reason: 'move_to_applications', required: true })")
            await still(pg)
            assert await ctrl.get_attribute("data-update-reason") == "move_to_applications"
            expected_move = "将 Cove 移到「应用程序」后再更新" if lang == "zh" else "Move Cove to Applications before updating"
            assert await ctrl.locator('[role="alert"]').inner_text() == expected_move
            assert await pg.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
            assert not pg.errors, pg.errors


async def update_dots(browser, base):
    # available (not required): dot on About only, NOT on the rail Settings entry.
    async with await open_desktop(browser, base, "module=settings&update=available") as pg:
        await still(pg)
        settings_btn = pg.locator('nav button[title="设置"]')
        about_row = pg.locator('[data-settings-nav="about"]')
        assert await settings_btn.locator(".rail-dot").count() == 0
        assert await about_row.locator('.dot[data-attention="needs_you"]').count() == 1
        assert not pg.errors, pg.errors

    # required + available: amber dot on BOTH rail Settings entry and About row.
    async with await open_desktop(browser, base, "module=settings&update=available&required=1") as pg:
        await still(pg)
        settings_btn = pg.locator('nav button[title="设置"]')
        about_row = pg.locator('[data-settings-nav="about"]')
        assert await settings_btn.locator('.rail-dot[data-attention="needs_you"]').count() == 1
        assert await about_row.locator('.dot[data-attention="needs_you"]').count() == 1
        assert not pg.errors, pg.errors

    # required + none (build cannot update or no package): neither dot appears.
    async with await open_desktop(browser, base, "module=settings&required=1") as pg:
        await still(pg)
        settings_btn = pg.locator('nav button[title="设置"]')
        about_row = pg.locator('[data-settings-nav="about"]')
        assert await settings_btn.locator(".rail-dot").count() == 0
        assert await about_row.locator(".dot").count() == 0
        assert not pg.errors, pg.errors


async def outdated_actions(browser, base):
    # Without an offer (update=none), cloud (client_outdated) keeps plain text and no Update App button.
    async with await open_desktop(browser, base, "data=worst&domain=cloud&module=devices") as pg:
        await still(pg)
        head = pg.locator("[data-domain-frame='cloud'] [data-frame-head]")
        assert "需要更新 App" in await head.inner_text()
        assert await head.get_by_role("button", name="更新 App").count() == 0
        assert not pg.errors, pg.errors

    # With an offer, Devices FrameHead, session composer, terminal ProblemLine and new-session strip each show
    # "更新 App" and open Settings -> About.
    async with await open_desktop(browser, base, "data=worst&domain=cloud&module=devices&update=available&required=1") as pg:
        await still(pg)
        await pg.locator("[data-domain-frame='cloud'] [data-frame-head]").get_by_role("button", name="更新 App").click()
        await still(pg)
        assert await pg.evaluate("window.coveDebug.state().module === 'settings' && window.coveDebug.state().settingsGroup === 'about'")
        assert await pg.locator('[data-app-update="available"]').count() == 1
        assert not pg.errors, pg.errors

    async with await open_desktop(browser, base, "data=worst&domain=cloud&update=available&required=1") as pg:
        await still(pg)
        # Open the cloud session w904 (chat face -> composer strip).
        await pg.evaluate("window.coveDebug.state().openSession('w904')")
        await still(pg)
        btn = pg.locator(".bottom-area").get_by_role("button", name="更新 App")
        assert await btn.count() == 1
        await btn.click()
        await still(pg)
        assert await pg.evaluate("window.coveDebug.state().module === 'settings' && window.coveDebug.state().settingsGroup === 'about'")

        # Return to w904 on terminal face -> ProblemLine shows "更新 App".
        await pg.evaluate("(() => { const s = window.coveDebug.state(); s.openSession('w904'); s.setFace('w904', 'terminal'); })()")
        await still(pg)
        term_btn = pg.locator("[data-problem-line]").get_by_role("button", name="更新 App")
        assert await term_btn.count() == 1
        await term_btn.click()
        await still(pg)
        assert await pg.evaluate("window.coveDebug.state().module === 'settings' && window.coveDebug.state().settingsGroup === 'about'")

        # New session on the outdated domain -> composer strip shows "更新 App".
        await pg.evaluate("window.coveDebug.state().newSession(null)")
        await still(pg)
        new_btn = pg.locator("main").get_by_role("button", name="更新 App")
        assert await new_btn.count() == 1
        await new_btn.click()
        await still(pg)
        assert await pg.evaluate("window.coveDebug.state().module === 'settings' && window.coveDebug.state().settingsGroup === 'about'")
        assert not pg.errors, pg.errors

    # Live Electron mode:
    # 1. DevicesPage says client_outdated and Update App ONCE (in FrameHead), with no duplicate DomainNoticeBanner.
    # 2. Settings -> Notifications renders DomainNoticeBanner with Update App when updatable (opening About)
    #    and hides Update App when update state is none (even if required: true).
    live_init = """window.__updateListeners = [];
    window.__updateState = { kind: 'available', version: '0.2.1', required: true };
    window.__setUpdateState = (next) => {
      window.__updateState = next;
      for (const fn of window.__updateListeners) fn(next);
    };
    window.cove = {
      os: 'darwin',
      windowAction() {},
      moveZoom() {},
      setNavigation() {},
      setLaunchAtLogin: async () => {},
      onOpenUrl: () => () => {},
      onOpenNotice: () => () => {},
      onCommand: () => () => {},
      onIdle: () => () => {},
      onAccentColor: (h) => { h(null); return () => {}; },
      pathForFile: () => '',
      update: {
        onState: (h) => {
          window.__updateListeners.push(h);
          h(window.__updateState);
          return () => { window.__updateListeners = window.__updateListeners.filter((x) => x !== h); };
        },
        check: async () => window.__updateState,
        dismissPairing: async () => {},
        start: async () => {},
        install: async () => {},
      },
      hub: {
        list: async () => [{
          hub_id: 'h-outdated',
          name: 'Workshop',
          addrs: ['127.0.0.1:47600'],
          fingerprint: 'AA',
          signed_in: true,
          credential_unreadable: false,
          state: { kind: 'outdated', min_version: '0.2.0' },
        }],
        pair: async () => ({ ok: false, error: { name: 'unreachable' } }),
        leave: async () => ({ ok: true, value: { revoked: true } }),
        uploadFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
        downloadFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
        saveFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
        previewFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
        fileApps: async () => null,
        openFile: async () => ({ ok: false, error: { name: 'unreachable' } }),
        cancelFile: () => {},
        open() {},
        close() {},
        send() {},
        setAddrs() {},
        setPush() {},
        closing() {},
        drop() {},
        onFrame: () => () => {},
        onState: () => () => {},
      },
    };"""
    ctx = await browser.new_context(viewport={"width": 1280, "height": 840}, locale="zh-CN")
    pg = await ctx.new_page()
    pg.errors = []
    pg.on("pageerror", lambda e: pg.errors.append(str(e)))
    await pg.add_init_script(live_init)
    try:
        await pg.goto(base, wait_until="networkidle")
        devices_btn = pg.locator('nav button[title="设备"]')
        await devices_btn.wait_for(timeout=5000)
        await devices_btn.click()
        await pg.locator("[data-frame-head]").wait_for(timeout=5000)
        await still(pg)
        head = pg.locator("[data-frame-head]")
        head_text = await head.inner_text()
        assert "0.2.0" in head_text, head_text
        # Exactly one Update App button on the Devices page (in FrameHead) and zero duplicate banners.
        assert await pg.locator('main[data-module="devices"] [data-domain-notice]').count() == 0
        update_btns = pg.locator('main[data-module="devices"]').get_by_role("button", name="更新 App")
        assert await update_btns.count() == 1
        await update_btns.click()
        await still(pg)
        assert await pg.locator('[data-app-update="available"]').count() == 1

        # Give the cached domain push capability so Settings -> Notifications mounts DomainNoticeBanner.
        await pg.evaluate("""async () => {
          const { live } = await import('/src/data/live.ts');
          live.store.setState((s) => ({
            domains: {
              ...s.domains,
              'h-outdated': { ...s.domains['h-outdated'], hello: { modules: ['push'] } },
            },
          }));
        }""")
        await pg.locator('[data-settings-nav="notifications"]').click()
        await still(pg)
        banner = pg.locator('[data-domain-notice="client_outdated"]')
        assert await banner.count() == 1
        assert "0.2.0" in await banner.inner_text()
        assert await banner.get_by_role("button", name="更新 App").count() == 1
        await banner.get_by_role("button", name="更新 App").click()
        await still(pg)
        assert await pg.locator('[data-app-update="available"]').count() == 1

        # When no update offer exists (even with required: true), DomainNoticeBanner hides Update App.
        await pg.evaluate("window.__setUpdateState({ kind: 'none', required: true })")
        await pg.locator('[data-settings-nav="notifications"]').click()
        await still(pg)
        assert await banner.count() == 1
        assert await banner.get_by_role("button", name="更新 App").count() == 0
        assert not pg.errors, pg.errors
    finally:
        await ctx.close()


async def pairing_update_and_dismiss(browser, base):
    # First-launch pairing version gate embeds AppUpdate; Esc returns to link field and dismisses the pairing offer.
    async with await open_desktop(browser, base, "first=1&pair=client_outdated&update=available&required=1&pairing=1") as pg:
        form = pg.locator("[data-direct-connect]")
        field = form.locator("input")
        await field.fill(PAIR_LINK)
        await field.press("Enter")
        await form.locator(".text-title").wait_for(timeout=5000)
        assert await form.locator(".text-title").inner_text() == "需要更新 App"
        assert await form.locator('[data-app-update="available"]').count() == 1
        assert await form.get_by_role("button", name="更新到 0.2.1").count() == 1

        # Leave via Escape -> back to link input AND pairing offer dismissed.
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await form.locator("input").input_value() == PAIR_LINK
        assert await pg.evaluate("window.coveDebug.update.check().then(s => s.kind === 'none' && !s.required)")
        assert not pg.errors, pg.errors

    # Join Domain drawer version gate embeds AppUpdate; first Esc returns to link input and clears rail dot,
    # while closing the drawer via X also dismisses the pairing offer.
    async with await open_desktop(browser, base, "module=devices&pair=client_outdated&update=available&required=1&pairing=1") as pg:
        await pg.evaluate("window.coveDebug.state().openDrawer({kind:'joinDomain'})")
        await still(pg)
        settings_btn = pg.locator('nav button[title="设置"]')
        assert await settings_btn.locator('.rail-dot[data-attention="needs_you"]').count() == 1

        form = pg.locator("[data-direct-connect]")
        field = form.locator("input")
        await field.fill(PAIR_LINK)
        await field.press("Enter")
        await form.locator(".text-title").wait_for(timeout=5000)
        assert await form.locator('[data-app-update="available"]').count() == 1

        # First Esc returns to link input (drawer stays open) and dismisses the pairing offer & rail dot.
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.locator('[data-drawer="joinDomain"]').count() == 1
        assert await form.locator("input").count() == 1
        assert await settings_btn.locator(".rail-dot").count() == 0
        assert await pg.evaluate("window.coveDebug.update.check().then(s => s.kind === 'none' && !s.required)")

        # Second Esc leaves the auto-focused link input; third Esc closes the drawer.
        await pg.keyboard.press("Escape")
        await pg.keyboard.press("Escape")
        await still(pg)
        assert await pg.locator('[data-drawer="joinDomain"]').count() == 0
        assert not pg.errors, pg.errors

    # Starting an update in the pairing version gate and then closing the drawer keeps the download running
    # while clearing the temporary required flag.
    async with await open_desktop(browser, base, "module=devices&pair=client_outdated&update=available&required=1&pairing=1") as pg:
        await pg.evaluate("window.coveDebug.state().openDrawer({kind:'joinDomain'})")
        form = pg.locator("[data-direct-connect]")
        field = form.locator("input")
        await field.fill(PAIR_LINK)
        await field.press("Enter")
        await form.locator(".text-title").wait_for(timeout=5000)
        await form.get_by_role("button", name="更新到 0.2.1").click()
        await still(pg)
        assert await form.locator('[data-app-update="downloading"]').count() == 1

        await pg.locator('[data-drawer="joinDomain"] header button').click()
        await still(pg)
        assert await pg.locator('[data-drawer="joinDomain"]').count() == 0
        state = await pg.evaluate("window.coveDebug.update.check()")
        assert state["kind"] == "downloading" and state["required"] is False
        assert not pg.errors, pg.errors

    # Closing the Join Domain drawer while pairing is still in flight (before the version page mounts)
    # still calls dismissPairing() and clears the pairing offer and Settings dot.
    async with await open_desktop(browser, base, "module=devices&pair=client_outdated&update=available&required=1&pairing=1") as pg:
        await pg.evaluate("""() => {
          window.__dismissCalls = 0;
          const orig = window.coveDebug.update.dismissPairing.bind(window.coveDebug.update);
          window.coveDebug.update.dismissPairing = async () => { window.__dismissCalls += 1; return orig(); };
          window.coveDebug.state().openDrawer({ kind: 'joinDomain' });
        }""")
        await still(pg)
        form = pg.locator("[data-direct-connect]")
        field = form.locator("input")
        await field.fill(PAIR_LINK)
        await field.press("Enter")
        assert await form.locator("[data-connect-status]").inner_text() == "正在连接"

        await pg.locator('[data-drawer="joinDomain"] header button').click()
        await still(pg)
        assert await pg.locator('[data-drawer="joinDomain"]').count() == 0
        assert await pg.evaluate("window.__dismissCalls") >= 1
        assert await pg.evaluate("window.coveDebug.update.check().then(s => s.kind === 'none' && !s.required)")
        assert await pg.locator('nav button[title="设置"] .rail-dot').count() == 0
        assert not pg.errors, pg.errors


CASES = {
    "D193": ("Settings About checks on open and renders available, downloading, preparing, ready and failed update states", about_states),
    "D194": ("Update dots mark About when available, both rail Settings and About when required, and neither when none", update_dots),
    "D195": ("App update required surfaces show Update App only when updatable and open Settings About", outdated_actions),
    "D196": ("Pairing client_outdated page embeds AppUpdate and dismisses the pairing offer when left or closed", pairing_update_and_dismiss),
}
