import { readFileSync } from "node:fs";
import { join } from "node:path";
import { World } from "@agent-bridge/conformance";
import type { ScreenSnapshot } from "@agent-bridge/term";
import { agy } from "../src/index.js";

// Local 1.6.6 PTY, 385 synthetic conversations. /resume took the paste as a search
// while leaving the empty composer in view. The last two frames are after it closed.
export const screen = (name: string): ScreenSnapshot => JSON.parse(readFileSync(join(import.meta.dir, "screens", `${name}.json`), "utf8"));
export const ready = screen("startup-ready");
export const pasted = screen("startup-pasted");
export const draft = (text: string) => ({ ...pasted, lines: pasted.lines.map((line) => line.replace("startup probe", text)) });
export const first = "startup probe";
const prompt = (id: string, text = id) => ({ input_id: id, ext: { _test: { id } }, parts: [{ type: "text" as const, text }] });
export const paste = "\x1b[200~startup probe\x1b[201~";

export async function launch(body = first, bracketed = true) {
  const world = new World({
    adapters: [agy],
    config: { allow_untested_writes: true, startup_timeout_ms: 10000, lifecycle: { agents: [{ id: "agy", version: "1.6.6" }] } },
    launch: () => ({ ok: true, run: "one", terminal: { writable: true, cols: 100, rows: 30, screen: true } }),
  });
  const phone = await world.connect("phone");
  const created = (await phone.call("session/create", { agent: "agy", idempotency_key: "new", first_input: prompt("first", body) })) as { session: { id: string } };
  const session = created.session.id;
  await phone.subscribe(session);
  if (bracketed) await world.output(session, "\x1b[?2004h");
  await world.output(session, "\x1b]7501;state=idle:app=antigravity\x07");
  return {
    phone,
    world,
    session,
    view: () => phone.snapshot(session),
    show: (s: ScreenSnapshot) => world.screen(session, s),
    typed: () => world.typed(session),
    send: (id: string, text = id) => phone.call("session/prompt", { session, ...prompt(id, text) }),
  };
}
