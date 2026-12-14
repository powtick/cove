import { defineConfig } from "electron-vite";
import { defaultServerConditions } from "vite";
import { renderer } from "./vite.renderer.config";

export default defineConfig({
  // The contract and the ABP packages it uses are TypeScript source in the workspace, exported under the
  // `source` condition (as `bun --conditions=source` runs them); they are bundled, not loaded at run time.
  main: {
    ssr: { resolve: { conditions: ["source", ...defaultServerConditions] } },
    // The release stages only out/, with no workspace or node_modules at runtime.
    build: { externalizeDeps: false },
  },
  preload: {
    // Sandboxed preload scripts must be CommonJS.
    build: { rolldownOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } },
  },
  renderer,
});
