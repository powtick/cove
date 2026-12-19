// Each document gets its own policy before any content and an opaque, scripts-only sandbox.
// Only HTML can reach the network. Never include the app's file: scheme.
export const PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: http: data: blob:; connect-src https: http: wss: ws: data: blob:; style-src 'unsafe-inline' https: http: data:; img-src https: http: data: blob:; font-src https: http: data:; media-src https: http: data: blob:; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";

/** What the Mermaid frame may use: its own inline scripts (the bundled Mermaid and the call), inline styles, data. */
export const DIAGRAM_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'";

/** The policy as the document's first element, before anything that could load. */
export const policyMeta = (policy: string) => `<meta http-equiv="Content-Security-Policy" content="${policy}">`;

/** Text safe inside a `<script>`: a `</script>` or `<!--` in it can't end or change the element. */
export const scriptText = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
