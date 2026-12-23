// Each document gets its own policy before any content and an opaque, scripts-only sandbox.
// Only HTML can reach the network. Never include the app's file: scheme.
export const PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: http: data: blob:; connect-src https: http: wss: ws: data: blob:; style-src 'unsafe-inline' https: http: data:; img-src https: http: data: blob:; font-src https: http: data:; media-src https: http: data: blob:; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";

/** What the Mermaid frame may use: its own inline scripts (the bundled Mermaid and the call), inline styles, data. */
export const DIAGRAM_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'";

/** The policy as the document's first element, before anything that could load. */
export const policyMeta = (policy: string) => `<meta http-equiv="Content-Security-Policy" content="${policy}">`;

/**
 * Runs in an HTML page before its own scripts. An opaque origin refuses these features with an exception, which stops a
 * page that uses one while it starts. Each one that is refused, and no other, gets a stand-in that lives and ends with the
 * page. Only its source text goes into the page, so it can use nothing outside itself.
 */
function standIns() {
  const refused = (use: () => unknown) => {
    try {
      use();
      return false;
    } catch {
      return true;
    }
  };
  const memoryStorage = () => {
    const methods = Object.create(
      Storage.prototype,
      Object.getOwnPropertyDescriptors({
        get length() {
          return Object.keys(items).length;
        },
        key: (index: number) => Object.keys(items)[index] ?? null,
        getItem: (key: string) => (Object.hasOwn(items, key) ? items[key] : null),
        setItem: (key: string, value: unknown) => {
          put(key, value);
        },
        removeItem: (key: string) => {
          delete items[key];
        },
        clear: () => {
          for (const key of Object.keys(items)) delete items[key];
        },
      }),
    );
    const items: Record<string, string> = Object.create(methods);
    const put = (key: PropertyKey, value: unknown) => Reflect.defineProperty(items, key, { value: String(value), configurable: true, enumerable: true, writable: true });
    return new Proxy(items, {
      // As in a real Storage, an item named like a method is only reachable through getItem.
      get: (_, key) => Reflect.get(key in methods ? methods : items, key),
      set: (_, key, value) => put(key, value),
    });
  };
  for (const name of ["localStorage", "sessionStorage"] as const) {
    if (refused(() => window[name])) Object.defineProperty(window, name, { value: memoryStorage(), configurable: true, enumerable: true });
  }
  if (refused(() => document.cookie)) Object.defineProperty(document, "cookie", { get: () => "", set: () => undefined, configurable: true, enumerable: true });
  for (const name of ["pushState", "replaceState"] as const) {
    const change = History.prototype[name];
    History.prototype[name] = function (state, title, url) {
      try {
        change.call(this, state, title, url);
      } catch {
        // The state without the address. A state that can't be kept throws again, as it would anywhere.
        change.call(this, state, title);
      }
    };
  }
  document.currentScript?.remove();
}

/** The stand-ins as an element for the page's head, right after its policy. */
export const STAND_INS = `<script>(${standIns})()</script>`;

/** Text safe inside a `<script>`: a `</script>` or `<!--` in it can't end or change the element. */
export const scriptText = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
