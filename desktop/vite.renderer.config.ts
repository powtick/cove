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
  plugins: [react(), tailwindcss()],
  // The contract (`@cove/backend/ops`) and ABP are TypeScript source in the workspace, under the `source` condition.
  resolve: { alias: { "@design": resolve(repo, "design") }, conditions: ["source", ...defaultClientConditions] },
  server: { host: "127.0.0.1", port: 5180, strictPort: true, fs: { allow: [repo] } },
};

export default renderer;
