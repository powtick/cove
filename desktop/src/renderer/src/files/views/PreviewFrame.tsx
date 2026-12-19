import type { CSSProperties, Ref } from "react";

/**
 * srcdoc and blob documents inherit the app's CSP. Load a fixed local shell instead, and
 * send it the document once. Changing a document creates a fresh sandbox, while resizing
 * the panel leaves the page running. An opaque origin requires "*" as the target origin.
 */
export function PreviewFrame({ html, title, className, style, ref }: { html: string; title: string; className: string; style?: CSSProperties; ref?: Ref<HTMLIFrameElement> }) {
  return (
    <iframe
      key={html}
      ref={ref}
      title={title}
      sandbox="allow-scripts"
      allow=""
      referrerPolicy="no-referrer"
      src="./file-preview.html"
      className={className}
      style={style}
      onLoad={({ currentTarget: frame }) => {
        if (frame.dataset.sent) return;
        frame.dataset.sent = "true";
        frame.contentWindow?.postMessage(html, "*");
      }}
    />
  );
}
