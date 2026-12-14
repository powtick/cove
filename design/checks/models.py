"""Interaction regressions of the desktop model services (modules §4 “Model services”, components §7 “Groups”, “Attachments”), called by regress.py.

The evidence is the sample mode's action log and the page, never waiting on fixed durations. Run alone: python3 design/checks/models.py (it starts the server itself, see harness.py).
"""

import asyncio
import json
import sys

from harness import ST, PNG, model_menu, choose_model, appeared, open_desktop, desktop_server, settled
from playwright.async_api import TimeoutError as PlaywrightTimeout
from playwright.async_api import async_playwright

# The registration examples the CLI's help shows (backend/src/ops/provider-examples.ts): the forms' placeholders.
ENV_EXAMPLE_HEAD = "export ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic\nexport ANTHROPIC_AUTH_TOKEN=<your-deepseek-key>"
TOML_EXAMPLE_HEAD = 'model_provider = "deepseek"\n[model_providers.deepseek]'

# The open menu as it is grouped: each group's small heading (none for a lone group), its rows, which one is checked.
MENU = """(() => {
  const menu = [...document.querySelectorAll('[role=menu]')].at(0);
  if (!menu) return null;
  const rows = (root) => [...root.querySelectorAll('[role=menuitem]')].map((i) => i.querySelector('.truncate')?.textContent.trim() ?? i.textContent.trim());
  const checked = [...menu.querySelectorAll('[role=menuitem]')].filter((i) => i.querySelector('svg.lucide-check')).map((i) => {
    const g = i.closest('[role=group]');
    return [g ? g.firstElementChild.textContent.trim() : null, i.querySelector('.truncate')?.textContent.trim()];
  });
  const groups = [...menu.querySelectorAll('[role=group]')];
  return { groups: groups.length ? groups.map((g) => [g.firstElementChild.textContent.trim(), rows(g)]) : [[null, rows(menu)]], checked };
})()"""
PILL = "document.querySelector('main [aria-label=\"模型\"]')?.textContent.trim() ?? null"
# The picked files above the box and the files of the last message: each drawn as an image or as a file block.
TILES = """((root) => [...document.querySelectorAll(`${root} [data-attachment]`)].map((t) => [t.dataset.attachment, t.dataset.as]))"""
FORM = """(() => {
  const f = document.querySelector('[role=dialog] [data-form]');
  if (!f) return null;
  const boxes = [...f.querySelectorAll('input:not([type=hidden]), textarea')];
  return { form: f.dataset.form, title: f.querySelector('h2')?.textContent.trim(), focus: document.activeElement?.getAttribute('aria-label') ?? null,
    agent: f.querySelector("[data-provider-agent]")?.textContent, agents: [...f.querySelectorAll('[role=radio]')].map((r) => r.textContent.trim()),
    boxes: boxes.map((b) => [b.getAttribute('aria-label'), b.getAttribute('placeholder'), b.getAttribute('aria-invalid') === 'true']),
    efforts: [...f.querySelectorAll('[aria-pressed]')].map((b) => b.textContent.trim() + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')),
    errors: [...f.querySelectorAll('[data-form-error]')].map((e) => e.textContent.trim()),
    imageLabel: f.querySelector('[role=switch]')?.getAttribute("aria-label"), image: f.querySelector('[role=switch]')?.getAttribute('aria-checked') ?? null, effort: f.querySelector('button[aria-label="默认档位"]')?.textContent.trim() ?? null,
    remove: f.querySelector('[data-remove]')?.textContent.trim() ?? null,
    done: [...f.querySelectorAll('button')].at(-1)?.textContent.trim(), ready: ![...f.querySelectorAll('button')].at(-1)?.disabled };
})()"""
CARDS = """[...document.querySelectorAll('[data-drawer] [data-provider]')].map((c) => [c.dataset.provider, c.querySelector('button').textContent.trim(),
  [...c.querySelectorAll('[data-model]')].map((m) => m.textContent.trim())])"""


def box(form, label):
    return next((b for b in (form or {}).get("boxes", []) if b[0] == label), None)


async def desktop(browser, base: str, ok) -> None:
    pg = None

    async def fresh(query=""):
        nonlocal pg
        if pg is not None:
            await pg.close()
        pg = await open_desktop(browser, base, query)
        # A missing control fails in a few seconds, not the default 30.
        pg.set_default_timeout(5000)
        await settled(pg)

    async def log():
        return await pg.evaluate("window.coveDebug.log().filter((x) => x.action.startsWith('provider/') || x.action.startsWith('model/'))")

    async def models_page(domain="studio", hub="mini"):
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: '{hub}', page: 'models' }})")
        await settled(pg)

    async def form():
        return await pg.evaluate(FORM) if await appeared(pg, "[role=dialog] [data-form]") else None

    async def press(name, within="[role=dialog] [data-form]"):
        await pg.locator(within).get_by_role("button", name=name, exact=True).click()
        await settled(pg)

    async def fill(label, text):
        await pg.locator("[role=dialog] [data-form]").get_by_label(label, exact=True).fill(text)
        await settled(pg)

    async def menu(choose=()):
        """Opens the model menu of the box on screen, reads it, and picks `choose` (a model, then its effort)."""
        await model_menu(pg)
        seen = await pg.evaluate(MENU)
        if not choose:
            await pg.keyboard.press("Escape")
        for name in choose:
            await choose_model(pg, name)
        await settled(pg)
        return seen

    pg_errors = []
    walked = None
    first = page = adding = taken = unread = nokey = added = model_new = model_bad = model_ready = modeled = edited = dropped = cancelled = gone = escaped = out = lab = None
    pg_log = []
    try:
        # D97 registering, editing and deleting (modules §4 “Model services”)
        await fresh("module=devices")
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'mini' }})")
        await settled(pg)
        first = await pg.evaluate("[...document.querySelectorAll('[data-drawer] [data-category]')].map((c) => [c.dataset.category, c.textContent.trim()])")
        await pg.locator('[data-category="models"]').click()
        await settled(pg)
        page = (await pg.evaluate("document.querySelector('[data-drawer] h2')?.textContent.trim()"), await pg.evaluate(CARDS))
        await pg.locator('[data-provider="p2"] button').first.click()
        readonly = await form()
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=dialog]", gone=True)
        await pg.locator("[data-add=provider]").click()
        adding = await form()
        await fill("名字", "DeepSeek")
        taken = await form()
        await pg.get_by_role("radio", name="Codex").click()
        await settled(pg)
        taken = (taken, await form())
        await fill("名字", "DeepSeek 2")
        await fill("config.toml", 'base_url = "https://api.deepseek.com/"')
        await fill("Key", "sk-live-9999ffff")
        await press("添加")
        unread = await form()
        await fill("config.toml", '[model_providers.ds]\nname = "DeepSeek"\nbase_url = "https://api.deepseek.com/"')
        await fill("Key", "")
        await press("添加")
        nokey = await form()
        await fill("Key", "sk-live-9999ffff")
        await pg.locator("[role=dialog]").get_by_label("Key", exact=True).press("Enter")
        await appeared(pg, "[role=dialog]", gone=True)
        added = (await log(), await pg.evaluate(CARDS))
        await pg.locator('[data-provider="p3"] [data-add="model"]').click()
        model_new = await form()
        await fill("模型名", "deepseek chat")
        await fill("上下文窗口", "1M")
        model_bad = await form()
        await fill("模型名", "deepseek-chat")
        await fill("上下文窗口", "65536")
        for e in ("high", "low"):
            await pg.locator("[role=dialog]").get_by_role("button", name=e, exact=True).click()
        await settled(pg)
        model_ready = await form()
        await press("添加")
        await appeared(pg, "[role=dialog]", gone=True)
        modeled = (await log(), await pg.evaluate(CARDS))
        await pg.locator('[data-model="m4"]').click()
        await form()
        await fill("上下文窗口", "131072")
        await press("保存")
        await appeared(pg, "[role=dialog]", gone=True)
        edited = (await log())[len(modeled[0]):]
        # Deleting asks once; Esc on the question keeps the form, confirming the second time deletes.
        await pg.locator('[data-model="m4"]').click()
        await form()
        await press("删除模型")
        await appeared(pg, "[data-confirm]")
        asked = await pg.evaluate("({ text: document.querySelector('[data-confirm]').innerText.replace(/\\s+/g, ' ').trim(), focus: document.activeElement?.textContent.trim() })")
        await pg.keyboard.press("Escape")
        await appeared(pg, "[data-confirm]", gone=True)
        cancelled = (asked, await pg.evaluate(FORM), len(await log()))
        await press("删除模型")
        await appeared(pg, "[data-confirm]")
        await press("删除", "[data-confirm]")
        await appeared(pg, "[role=dialog]", gone=True)
        await pg.locator('[data-provider="p1"] button').first.click()
        await form()
        await press("删除提供商")
        await appeared(pg, "[data-confirm]")
        provider_asked = await pg.evaluate("document.querySelector('[data-confirm]').innerText.replace(/\\s+/g, ' ').trim()")
        await press("删除", "[data-confirm]")
        await appeared(pg, "[role=dialog]", gone=True)
        dropped = ((await log())[len(modeled[0]) + 1 :], provider_asked, await pg.evaluate(CARDS))
        # Esc drops what was typed; the focus goes back to the row it was opened from.
        await pg.locator("[data-add=provider]").click()
        await form()
        await fill("名字", "Other")
        await pg.keyboard.press("Escape")
        await appeared(pg, "[role=dialog]", gone=True)
        escaped = (len(await log()), await pg.evaluate("document.activeElement?.dataset.add ?? null"))
        await pg.keyboard.press("Escape")
        await settled(pg)
        gone = await pg.evaluate("document.querySelector('[data-category=\"models\"]')?.textContent.trim() ?? null")
        pg_log = await log()
        await fresh("module=devices&conn=hub")
        await models_page()
        out = await pg.evaluate("[...document.querySelectorAll('[data-drawer] [data-provider] button, [data-drawer] [data-add]')].every((b) => b.disabled)")
        await fresh("module=devices&domain=lab")
        await pg.evaluate(f"{ST}.openDrawer({{ kind: 'card', role: 'hub', id: 'studio' }})")
        await settled(pg)
        lab = await pg.evaluate("document.querySelector('[data-category=\"models\"]')?.textContent.trim() ?? null")
        await models_page("lab", "studio")
        lab = (lab, await pg.evaluate(CARDS), await pg.evaluate("[...document.querySelectorAll('[data-drawer] [data-add]')].map((b) => b.textContent.trim())"))
        pg_errors += pg.errors
    except (PlaywrightTimeout, AttributeError, TypeError) as err:
        walked = str(err).splitlines()[0]
    secret = "sk-live" in json.dumps(pg_log)
    ok(
        "D97 model services (modules §4): the hub drawer's first-level category rows start with “Model services” with 2 at the row end; the second level holds two cards (Claude Code's and Codex's DeepSeek, each with its models, the key's last 4 characters at the row end), last “Add Provider”;"
        "Add Provider puts focus on the name, offers only Claude Code and Codex as agents, places DeepSeek's real spelling as the placeholder, disables “Add” until filled in, and outlines a name taken on the same agent red (taken on Codex too); when Codex's config can't be read, config.toml is outlined red with “Couldn't read this config”,"
        "and without a key the Key field is outlined red with “Invalid Key format”, the form staying open and sending nothing; Return inside Key = add, sending 1 provider/create (without the key), the new card last with …ffff at the row end; adding a model: a name with spaces and “1M” outlined red, the effort list Codex's eight,"
        "picking high then low, the default effort the high picked first and multimodal off by default, adding sending 1 model/create; changing the context window and saving sends 1 model/update; deleting a model asks once (focus on Cancel, Esc cancelling with the form kept), deleting sending 1 model/remove;"
        "deleting a provider asks “key can't be recovered, its 2 models are deleted too”, sending 1 provider/remove, the card gone and the row end becoming 2; Esc closes the form sending nothing, focus back on “Add Provider”; with the hub unreachable nothing on this page is clickable; 实验室 has no providers: no number at the row end, only “Add Provider”",
        walked is None
        and first is not None and first[0] == ["models", "模型服务2"]
        and page == ("模型服务", [["p1", "DeepSeek…a1b2", ["deepseek-flash", "deepseek-v4-pro"]], ["p2", "DeepSeek…c3d4", ["deepseek-flash"]]])
        and readonly["agent"] == "Codex" and readonly["agents"] == []
        and adding is not None and adding["focus"] == "名字" and adding["agents"] == ["Claude Code", "Codex"] and not adding["ready"] and adding["done"] == "添加"
        and box(adding, "名字")[1] == "DeepSeek" and box(adding, "环境变量")[1].startswith(ENV_EXAMPLE_HEAD)
        and taken is not None and all(box(f, "名字")[2] and not f["ready"] for f in taken) and box(taken[1], "Key") is not None
        and unread is not None and unread["errors"] == ["无法读取这段配置"] and box(unread, "config.toml")[2] and box(unread, "config.toml")[1].startswith(TOML_EXAMPLE_HEAD)
        and box(unread, "Key")[1] == "<your-deepseek-key>"
        and nokey is not None and nokey["errors"] == ["Key 格式不正确"] and box(nokey, "Key")[2] and not box(nokey, "config.toml")[2]
        and added is not None and added[0] == [{"action": "provider/create", "domain": "studio", "provider": "p3", "agent": "codex", "name": "DeepSeek 2"}]
        and added[1][-1] == ["p3", "DeepSeek 2…ffff", []]
        and model_new is not None and model_new["imageLabel"] == "多模态" and model_new["title"] == "添加模型" and model_new["focus"] == "模型名" and model_new["image"] == "false" and box(model_new, "模型名")[1] == "deepseek-flash"
        and box(model_new, "上下文窗口")[1] == "1048576" and box(model_new, "其它")[1] == 'model_verbosity = "low"'
        and model_new["efforts"] == ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
        and model_bad is not None and box(model_bad, "模型名")[2] and box(model_bad, "上下文窗口")[2] and not model_bad["ready"]
        and model_ready is not None and model_ready["ready"] and [e for e in model_ready["efforts"] if e.endswith("*")] == ["low*", "high*"] and model_ready["effort"] == "high"
        and modeled is not None and modeled[0][-1] == {"action": "model/create", "domain": "studio", "provider": "p3", "model": "m4", "name": "deepseek-chat"} and modeled[1][-1] == ["p3", "DeepSeek 2…ffff", ["deepseek-chat"]]
        and edited == [{"action": "model/update", "domain": "studio", "provider": "p3", "model": "m4", "name": "deepseek-chat"}]
        and cancelled is not None and cancelled[0] == {"text": "删除模型「deepseek-chat」？ 选了它的会话下次恢复时要改选 取消 删除", "focus": "取消"} and cancelled[1]["form"] == "model"
        and cancelled[2] == len(modeled[0]) + 1
        and dropped is not None
        and dropped[0] == [{"action": "model/remove", "domain": "studio", "provider": "p3", "model": "m4"}, {"action": "provider/remove", "domain": "studio", "provider": "p1"}]
        and dropped[1] == "删除提供商「DeepSeek」？ key 无法找回，它的 2 个模型一起删除 取消 删除" and [c[0] for c in dropped[2]] == ["p2", "p3"]
        and escaped == (len(pg_log), "provider") and gone == "模型服务2" and not secret
        and out is True and lab == ("模型服务", [], ["添加提供商"]),
        walked or (first, page, adding, taken, unread, nokey, added, model_new, model_bad, model_ready, modeled, edited, cancelled, dropped, escaped, gone, secret, out, lab),
    )

    # D98 model menu grouping (components §7 “Groups”)
    walked = None
    studio = codex = lab = picked = again = fallback = None
    try:
        await fresh()
        await pg.evaluate(f"{ST}.openSession('s01')")
        await settled(pg)
        studio = await menu()
        await menu(("deepseek-flash", "max"))
        picked = await pg.evaluate(PILL)
        again = await menu()
        await pg.evaluate(f"{ST}.openSession('s03')")
        await settled(pg)
        codex = await menu()
        await pg.evaluate(f"{ST}.setDomain('lab')")
        await settled(pg)
        await pg.evaluate(f"{ST}.openSession('s12')")
        await settled(pg)
        lab = await menu()
        # The provider of the pick deleted: s01 shows the first available model.
        await pg.evaluate(f"{ST}.setDomain('studio')")
        await models_page()
        await pg.locator('[data-provider="p1"] button').first.click()
        await form()
        await press("删除提供商")
        await appeared(pg, "[data-confirm]")
        await press("删除", "[data-confirm]")
        await appeared(pg, "[role=dialog]", gone=True)
        await pg.evaluate(f"{ST}.setModule('sessions'); {ST}.openSession('s01')")
        await settled(pg)
        fallback = await pg.evaluate(PILL)
        pg_errors += pg.errors
    except (PlaywrightTimeout, AttributeError, TypeError) as err:
        walked = str(err).splitlines()[0]
    ok(
        "D98 model menu grouping: s01 (Claude Code, 工坊) lists “Subscription”'s four then “DeepSeek”'s two, group names as subheadings; picking deepseek-flash → max, the pill writes only “deepseek-flash max” without the provider,"
        "and reopening the check is on the DeepSeek group's row; s03 (Codex) shows two subscription models and one DeepSeek; 实验室 has no providers: only subscriptions, no group names; after deleting the provider s01 picked, s01 falls back to “Opus 5.5 high”",
        walked is None
        and studio == {"groups": [["订阅", ["Opus 5.5", "Fable", "Sonnet 5.5", "Haiku 5.5"]], ["DeepSeek", ["deepseek-flash", "deepseek-v4-pro"]]], "checked": [["订阅", "Opus 5.5"]]}
        and picked == "deepseek-flash max" and again is not None and again["checked"] == [["DeepSeek", "deepseek-flash"]]
        and codex == {"groups": [["订阅", ["GPT-6.2 Sol", "GPT-6.2 Sol mini"]], ["DeepSeek", ["deepseek-flash"]]], "checked": [["订阅", "GPT-6.2 Sol"]]}
        and lab == {"groups": [[None, ["Opus 5.5", "Fable", "Sonnet 5.5", "Haiku 5.5"]]], "checked": [[None, "Opus 5.5"]]}
        and fallback == "Opus 5.5 high",
        walked or (studio, picked, again, codex, lab, fallback),
    )

    # D99 with a model that doesn't support multimodal, images send as files (components §7 “Attachments”)
    walked = None
    seen = back = sent = None
    try:
        await fresh()
        await pg.evaluate(f"{ST}.newSession(null)")
        await settled(pg)
        await pg.locator("main input[type=file]").set_input_files([{"name": "shot.png", "mimeType": "image/png", "buffer": PNG}, {"name": "notes.txt", "mimeType": "text/plain", "buffer": b"x"}])
        await settled(pg)
        before = await pg.evaluate(f"{TILES}('main .composer-block')")
        await menu(("deepseek-v4-pro",))
        seen = (before, await pg.evaluate(f"{TILES}('main .composer-block')"), await pg.locator("main").get_by_role("button", name="按文件发送").count())
        await menu(("Opus 5.5", "high"))
        back = await pg.evaluate(f"{TILES}('main .composer-block')")
        await menu(("deepseek-v4-pro",))
        await pg.get_by_role("textbox", name="提示词").fill("看看这张图")
        await pg.keyboard.press("Enter")
        await settled(pg)
        created = (await pg.evaluate(f"{ST}.detail")).get("id")
        await pg.evaluate(f"{ST}.openSession('{created}')")
        await settled(pg)
        sent = (await pg.evaluate(f"{TILES}('main')"), await pg.evaluate(PILL), await pg.locator("main img[alt='shot.png']").count())
        pg_errors += pg.errors
    except (PlaywrightTimeout, AttributeError, TypeError) as err:
        walked = str(err).splitlines()[0]
    ok(
        "D99 a model without multimodal support: attaching an image and a file on the new session page, the image is a thumbnail; after picking deepseek-v4-pro (multimodal off) the image is drawn as a file block with no “Send as file” switch, not blocked and not questioned; back on Opus 5.5 it's a thumbnail again;"
        "sending with deepseek-v4-pro, the message's image in the created session is a file block too (no thumbnail), the pill reading deepseek-v4-pro",
        walked is None
        and seen == ([["shot.png", "image"], ["notes.txt", "file"]], [["shot.png", "file"], ["notes.txt", "file"]], 0)
        and back == [["shot.png", "image"], ["notes.txt", "file"]]
        and sent is not None and ["shot.png", "file"] in sent[0] and sent[1] == "deepseek-v4-pro" and sent[2] == 0,
        walked or (seen, back, sent),
    )
    ok("D model services page has no errors", not pg_errors, pg_errors)
    await pg.close()


async def main() -> int:
    results = []

    def ok(name, cond, info=""):
        results.append(bool(cond))
        print(("PASS " if cond else "FAIL ") + name + (f" · {info}" if info and not cond else ""))

    with desktop_server() as desktop_url:
        async with async_playwright() as p:
            browser = await p.chromium.launch()
            await desktop(browser, desktop_url, ok)
            await browser.close()
    print(f"\n{sum(results)}/{len(results)} PASS")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
