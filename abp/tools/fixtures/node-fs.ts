// The repository's files for the conformance loaders, read with node:fs:
// what the tools pass where @agent-bridge/conformance asks for a FixtureFs.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { FixtureFs } from "@agent-bridge/conformance";

/** A FixtureFs over the real file system. */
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

/** The repository root. */
export const ROOT = join(import.meta.dir, "..", "..");
