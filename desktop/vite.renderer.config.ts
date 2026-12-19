import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, loadEnv, type UserConfig } from "vite";

const repo = resolve(import.meta.dirname, "..");
const version = loadEnv("production", false, "COVE_APP_VERSION").COVE_APP_VERSION;

/**
 * The renderer on its own: used by electron-vite for the app, and by plain Vite for the browser
 * (`bun run desktop:dev`), where it runs on the sample data with the dev panel.
 */
export const renderer: UserConfig = {
  root: resolve(import.meta.dirname, "src/renderer"),
  define: version ? { COVE_BUILD_VERSION: JSON.stringify(version) } : {},
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "cove-app-policy",
      apply: "build",
      transformIndexHtml() {
        // Only the app document gets this policy. Let HTTP(S) frame requests reach the main process,
        // which cancels them before loading. A CSP frame rejection replaces the preview with an error page.
        return [
          {
            tag: "meta",
            injectTo: "head-prepend",
            attrs: {
              "http-equiv": "Content-Security-Policy",
              content:
                "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; frame-src 'self' blob: http: https:; base-uri 'none'; form-action 'none'",
            },
          },
        ];
      },
    },
  ],
  // The contract (`@cove/backend/ops`) and ABP are TypeScript source in the workspace, under the `source` condition.
  resolve: { alias: { "@design": resolve(repo, "design") }, conditions: ["source", ...defaultClientConditions] },
  server: { host: "127.0.0.1", port: 5180, strictPort: true, fs: { allow: [repo] } },
};

export default renderer;
