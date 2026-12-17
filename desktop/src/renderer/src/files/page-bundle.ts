import { staticPage } from "./html";

/*
 * The iPhone file page's renderer (design/files.md §7), built into apple/App/FilePage/page.js by
 * scripts/gen-file-page.ts. It runs only in the app's own script world of an isolated web view whose page may run no
 * script at all and load nothing but data: an HTML file is made static by the same `staticPage` as on the desktop and
 * shown in a frame with no permissions; a Mermaid diagram is drawn by the bundled Mermaid in strict mode. The file's
 * own scripts never run. Pictures and styles beside an HTML page come from the app through the `neighbor` handler.
 */

interface Handler {
  postMessage(message: unknown): Promise<unknown>;
}
type Bridge = { webkit?: { messageHandlers?: { neighbor?: Handler } } };
type Mermaid = { initialize(config: object): void; render(id: string, source: string): Promise<{ svg: string }> };

const neighbor = async (url: string, as: "text" | "picture"): Promise<string | null> => {
  const handler = (globalThis as Bridge).webkit?.messageHandlers?.neighbor;
  const answer = handler ? await handler.postMessage({ url, as }) : null;
  return typeof answer === "string" ? answer : null;
};

/** Draws `html` static in the page's frame; says whether something was left out. */
async function page(html: string): Promise<{ trimmed: boolean; skipped: boolean }> {
  const made = await staticPage(html, neighbor);
  const frame = document.getElementById("page");
  if (frame instanceof HTMLIFrameElement) frame.srcdoc = made.html;
  return { trimmed: made.trimmed, skipped: made.skipped };
}

/** Draws a Mermaid diagram into the page; its height, or the reason it couldn't. */
async function diagram(source: string, dark: boolean): Promise<{ height: number }> {
  const mermaid = (globalThis as { mermaid?: Mermaid }).mermaid;
  if (!mermaid) throw new Error("no diagram engine");
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default", fontFamily: "-apple-system, system-ui, sans-serif" });
  const { svg } = await mermaid.render("diagram", source);
  const out = document.getElementById("out");
  if (!out) throw new Error("no place to draw");
  out.innerHTML = svg;
  return { height: Math.ceil(out.getBoundingClientRect().height) };
}

(globalThis as { covePage?: unknown }).covePage = { page, diagram };
