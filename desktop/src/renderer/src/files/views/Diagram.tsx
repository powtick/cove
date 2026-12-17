import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { useStore } from "../../store";
import { Button } from "../../ui/Form";
import { DIAGRAM_POLICY, policyMeta, scriptText } from "../sandbox";

/*
 * A Mermaid diagram (design/files.md §7), drawn by the bundled Mermaid (`@mermaid-js/tiny`, loaded the first time one
 * shows) inside a frame of its own: sandboxed with scripts only, an origin that can't reach the app, and a policy
 * that loads nothing. Mermaid runs in its strict mode (labels escaped, no click handlers); clicks inside go nowhere.
 * The frame tells its height or why it couldn't draw, and nothing else.
 */

let bundle: Promise<string> | undefined;
const mermaidSource = () => {
  bundle ??= import("@mermaid-js/tiny/dist/mermaid.tiny.js?raw").then((m) => m.default);
  return bundle;
};

function diagramDocument(mermaid: string, source: string, dark: boolean): string {
  const call = `
document.addEventListener("click", (e) => e.preventDefault(), true);
(async () => {
  const send = (message) => parent.postMessage({ cove: "diagram", ...message }, "*");
  try {
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: ${dark ? '"dark"' : '"default"'}, fontFamily: "-apple-system, system-ui, sans-serif" });
    const { svg } = await mermaid.render("diagram", ${scriptText(source)});
    document.getElementById("out").innerHTML = svg;
    send({ height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
  } catch (error) {
    send({ error: String((error && error.message) || error) });
  }
})();`;
  return `<!doctype html><html><head>${policyMeta(DIAGRAM_POLICY)}<meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>:root{color-scheme:${dark ? "dark" : "light"}}html,body{margin:0;background:transparent}#out svg{display:block;margin:0 auto;max-width:100% !important;height:auto}</style></head><body><div id="out"></div><script>${mermaid}</script><script>${call}</script></body></html>`;
}

type Drawn = { height: number } | { error: string };

function readMessage(data: unknown): Drawn | null {
  if (!data || typeof data !== "object" || !("cove" in data) || data.cove !== "diagram") return null;
  if ("height" in data && typeof data.height === "number" && Number.isFinite(data.height)) return { height: Math.min(Math.max(data.height, 16), 20_000) };
  if ("error" in data && typeof data.error === "string") return { error: data.error.slice(0, 500) };
  return null;
}

/** The diagram, or one line saying it couldn't be drawn and, where there is one, the way to its source. */
export function Diagram({ source, title, onSource }: { source: string; title: string; onSource?: () => void }) {
  const t = useT();
  const dark = useStore((s) => s.theme === "dark");
  const [mermaid, setMermaid] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    let alive = true;
    mermaidSource().then(
      (got) => alive && setMermaid(got),
      () => alive && setDrawn({ error: "" }),
    );
    return () => {
      alive = false;
    };
  }, []);
  const html = useMemo(() => (mermaid ? diagramDocument(mermaid, source, dark) : null), [mermaid, source, dark]);
  useEffect(() => {
    setDrawn(null);
    if (!html) return;
    const heard = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const got = readMessage(e.data);
      if (got) setDrawn(got);
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, [html]);
  if (drawn && "error" in drawn)
    return (
      <div className="flex flex-col items-start gap-1 py-1" data-diagram="failed">
        <span role="alert" className="text-small text-text select-text">
          {t("files.diagramFailed")}
        </span>
        {onSource ? (
          <Button onClick={onSource}>{t("files.showSource")}</Button>
        ) : (
          // A fence in a document has no page of its own to switch to: its source shows here.
          <pre className="m-0 w-full overflow-x-auto rounded-item bg-fill p-1 font-mono text-code text-text select-text" data-diagram-source="">
            {source}
          </pre>
        )}
      </div>
    );
  return (
    <div className="w-full" data-diagram={drawn ? "drawn" : "drawing"}>
      {html && (
        <iframe ref={frame} title={title} sandbox="allow-scripts" srcDoc={html} referrerPolicy="no-referrer" allow="" className="block w-full border-0" style={{ height: drawn ? drawn.height : 1 }} />
      )}
    </div>
  );
}
