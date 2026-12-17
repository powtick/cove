/*
 * Documents a file page draws in isolation (design/files.md §7): an HTML page, a Mermaid diagram. Each goes into an
 * `<iframe sandbox>` as `srcdoc`, so it has an origin of its own that can't reach the app, its storage or the bridge;
 * its own policy (CSP) lets it load nothing from anywhere but what is written into it.
 */

/** What a static HTML page may use: pictures, styles, fonts and media put in as data; no script, no request. */
export const PAGE_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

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
