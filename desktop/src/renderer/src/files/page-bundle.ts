import { interactivePage } from "./html";

// Bundled by scripts/gen-file-page.ts. Only the shell in the app's WKContentWorld can ask
// for a neighbor. A page runs inside a sandboxed child, a diagram in a network-blocked web view.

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

/** Draws `html` in the page's frame; says whether something was left out. */
async function page(html: string): Promise<{ skipped: boolean }> {
  const made = await interactivePage(html, neighbor);
  const frame = document.getElementById("page");
  if (frame instanceof HTMLIFrameElement) frame.srcdoc = made.html;
  return { skipped: made.skipped };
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
