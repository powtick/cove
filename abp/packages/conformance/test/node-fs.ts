import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { FixtureFs } from "../src/index.js";

/** A FixtureFs over the real file system, for tests. */
export const nodeFs: FixtureFs = {
  list(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));
    } catch {
      return undefined;
    }
  },
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};

/** Repository root. */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[\\/]$/, "");
