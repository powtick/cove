import { appendFileSync } from "node:fs";
import { isNumericVersion } from "@cove/backend/release";
import { tagVersion } from "./backend.js";
import { entrypoint, run } from "./common.js";

// Reserve a separate range above the existing local builds. Keep CFBundleVersion
// within 4.2.2 digits. A re-run keeps the run number but gets a new attempt.
const FIRST_MAJOR = 1000;
const COMPONENT_BASE = 100;
const MAX_MAJOR = 9999;
const BUILD = /^[1-9]\d{0,3}(?:\.(?:0|[1-9]\d?)){0,2}$/;

function actionsBuild(env: NodeJS.ProcessEnv): string {
  if (![env.GITHUB_RUN_NUMBER, env.GITHUB_RUN_ATTEMPT].every((value) => value && /^[1-9]\d*$/.test(value))) throw new Error("Invalid GitHub Actions run number or attempt.");
  const run = Number(env.GITHUB_RUN_NUMBER);
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  const major = FIRST_MAJOR + Math.floor(run / COMPONENT_BASE);
  if (major > MAX_MAJOR || attempt >= COMPONENT_BASE) throw new Error("Exhausted GitHub Actions run number or attempt.");
  return `${major}.${run % COMPONENT_BASE}.${attempt}`;
}

function productVersion(version?: string): string {
  if (!version || !isNumericVersion(version) || version.split(".").some((part) => part !== String(Number(part)))) {
    throw new Error("Set COVE_APP_VERSION to a numeric product version X.Y.Z.");
  }
  return version;
}

// Only local checks may fall back to project metadata. A distribution always
// supplies the product version, and never modifies the source checkout.
export function appBuild(env: NodeJS.ProcessEnv, local?: { version: string; number: string }, assigned?: string) {
  const version = productVersion(env.COVE_APP_VERSION ?? local?.version);
  const number = assigned ?? (env.GITHUB_ACTIONS === "true" && !local ? actionsBuild(env) : (env.COVE_BUILD_NUMBER ?? local?.number));
  if (!number || !BUILD.test(number)) throw new Error("Supply a valid CFBundleVersion as COVE_BUILD_NUMBER or --assign argument.");
  return { version, number };
}

// Resolve once before any signing job. Use the backend's actual tag policy even
// when the dispatch didn't specify a version.
if (import.meta.main)
  await entrypoint("Cannot plan the release.", () => {
    const tags = run("git", ["tag", "--list", "v*"], { capture: true }).split("\n");
    const version = productVersion(tagVersion(tags, Bun.env.COVE_APP_VERSION || undefined));
    const output = Bun.env.GITHUB_OUTPUT;
    if (!output) throw new Error("Expected a GitHub Actions output file.");
    appendFileSync(output, `version=${version}\n`);
    console.log(`Building Cove ${version}`);
  });
