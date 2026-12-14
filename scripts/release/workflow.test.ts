// Run the workflow's real shell with a private PATH. Publishing commands
// cannot reach GitHub, Apple, Docker or the host's credential store.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { releaseAttachments, releaseSigner } from "./backend.js";
import { NOTICES, root } from "./common.js";

const job = z.object({
  if: z.string(),
  "runs-on": z.string(),
  "timeout-minutes": z.int().positive(),
  environment: z.string().optional(),
  permissions: z.record(z.string(), z.string()),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  steps: z.array(z.object({ id: z.string().optional(), if: z.string().optional(), run: z.string().optional(), uses: z.string().optional(), env: z.record(z.string(), z.string()).optional() })),
});
const { jobs, on } = z
  .object({
    on: z.strictObject({ workflow_dispatch: z.object({ inputs: z.record(z.string(), z.unknown()) }) }),
    jobs: z.strictObject({ verify: job, backend: job, mac: job, ios: job, testflight: job, publish: job }),
  })
  .parse(Bun.YAML.parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")));
const ci = z.object({ jobs: z.object({ changes: job.pick({ steps: true }) }) }).parse(Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")));
const filter = ci.jobs.changes.steps.find((step) => step.id === "filter")?.run;
if (!filter) throw new Error("Missing CI change detection step");

const version = "1.2.3";
const sha = "a".repeat(40);
const repo = "owner/repository";
const name = "Signed image";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cove-app-workflow-"));
  for (const tool of ["jq", "shasum", "sha256sum", "mkdir", "cp"]) symlinkSync(Bun.which(tool)!, join(dir, tool));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
set -eu
case "$*" in
  "api repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1")
    printf '{"workflow_runs":[{"head_sha":"%s","head_branch":"main","event":"push","status":"completed","conclusion":"%s"}]}' "$CI_SHA" "$RESULT" ;;
  "api repos/${repo}/git/matching-refs/tags/v${version}")
    printf '[{"ref":"refs/tags/%s"}]' "$TAG" ;;
  "release create "*)
    printf '%s\\n' "$@" > "$HOME/upload" ;;
  *) exit 10 ;;
esac
`,
    { mode: 0o700 },
  );
  writeFileSync(join(dir, "bun"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/args"\n', { mode: 0o700 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function runShell(key: keyof typeof jobs, match: string, extra: NodeJS.ProcessEnv) {
  const shell = jobs[key].steps.find((step) => step.run?.includes(match))?.run;
  if (!shell) throw new Error(`Missing ${key} workflow command: ${match}`);
  const env = {
    HOME: dir,
    PATH: dir,
    RUNNER_TEMP: dir,
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY: repo,
    GITHUB_RUN_ATTEMPT: "1",
    ARCHIVE_ATTEMPT: "1",
    COVE_APP_VERSION: version,
    IOS_BUILD: "1000.42.1",
    CI_SHA: sha,
    RESULT: "success",
    TAG: "v1.2.30",
    ...extra,
  };
  return Bun.spawnSync(["/bin/bash", "-e"], { cwd: dir, env, stdin: Buffer.from(shell) });
}

function run(key: keyof typeof jobs, match: string, extra: NodeJS.ProcessEnv = {}) {
  return runShell(key, match, extra).exitCode;
}

test.each([
  ["apple/Package.swift", "true"],
  ["docs/README.md", "false"],
])("CI filters a large push starting with %s", (first, expected) => {
  const before = "b".repeat(40);
  const context: Record<string, string> = { event_name: "push", "event.before": before, sha };
  const shell = filter.replace(/\$\{\{ github\.(\S+) \}\}/g, (_, key: string) => context[key] ?? "");

  for (const tool of ["cat", "grep"]) symlinkSync(Bun.which(tool)!, join(dir, tool));
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh
case "$*" in
  "cat-file -e ${before}^{commit}") exit 0 ;;
  "diff --name-only ${before}..${sha}") cat "$HOME/paths" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  // Exceed the pipe buffer so an early grep match can interrupt a writer.
  const docs = Array.from({ length: 20_000 }, (_, i) => `docs/page-${i}.md\n`).join("");
  writeFileSync(join(dir, "paths"), `${first}\n${docs}`);
  const env = { HOME: dir, PATH: dir, GITHUB_EVENT_NAME: "push", GITHUB_REF_NAME: "main", GITHUB_OUTPUT: join(dir, "output") };
  const result = Bun.spawnSync(["/bin/bash", "-e"], { cwd: dir, env, stdin: Buffer.from(shell) });
  expect(result.exitCode).toBe(0);
  const outputs = readFileSync(env.GITHUB_OUTPUT, "utf8").trim().split("\n");
  expect(outputs).toContain(`covekit=${expected}`);
  expect(outputs).toContain(`design=${expected}`);
  expect(outputs).toContain("backend=false");
});

test("only the owner can dispatch a whole release and only the final job can write", () => {
  expect(Object.keys(on.workflow_dispatch.inputs)).toEqual(["version"]);
  expect(jobs.verify.if).toContain("github.ref == 'refs/heads/main'");
  expect(jobs.verify.if).toContain("github.actor == github.repository_owner");
  expect(jobs.verify.permissions).toEqual({ actions: "read", contents: "read" });
  for (const [key, value] of Object.entries(jobs)) {
    expect(value.if).toContain("github.triggering_actor == github.repository_owner");
    if (key === "verify") continue;
    expect(value.environment).toBe("release");
    expect(value.permissions).toEqual(key === "publish" ? { contents: "write", packages: "write" } : { contents: "read" });
  }
});

test.each(["mac", "ios", "testflight"] as const)("%s selects Xcode 27.2 before any build or signing step and rejects a missing or different Xcode", (key) => {
  const developer = "/Applications/Xcode_27.2.app/Contents/Developer";
  const file = join(dir, "env");
  const versionCheck = "xcodebuild -version";
  const select = jobs[key].steps[0];
  const env = { ...select?.env, GITHUB_ENV: file };
  expect(jobs[key]["runs-on"]).toBe("xcode-27");
  expect(select?.run).toContain(versionCheck);
  expect(select?.env?.XCODE_VERSION).toBe("27.2");
  symlinkSync(Bun.which("grep")!, join(dir, "grep"));
  writeFileSync(
    join(dir, "xcodebuild"),
    `#!/bin/sh
[ "$*" = "-version" ] && [ "$DEVELOPER_DIR" = "${developer}" ] || exit 1
[ -n "$VERSION" ] || exit 1
printf 'Xcode %s\\nBuild version 27B52\\n' "$VERSION"
`,
    { mode: 0o700 },
  );
  for (const wrong of ["", "27.1", "27.20"]) {
    const result = runShell(key, versionCheck, { ...env, VERSION: wrong });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("Xcode 27.2 is required");
    expect(existsSync(file)).toBe(false);
  }
  expect(run(key, versionCheck, { ...env, VERSION: "27.2" })).toBe(0);
  expect(readFileSync(file, "utf8")).toBe(`DEVELOPER_DIR=${developer}\n`);
});

test("Mac packaging uses the imported keychain and always cleans up after an attempted import", () => {
  const { steps } = jobs.mac;
  const signing = steps.find((step) => step.run?.endsWith("signing.ts mac"));
  expect(signing?.id).toBe("signing");
  const pack = steps.find((step) => step.id === "package");
  expect(pack?.env?.CSC_KEYCHAIN).toBe(`\${{ steps.${signing?.id}.outputs.keychain_path }}`);
  expect(pack?.env?.COVE_ASC_KEY_PATH).toBe(`\${{ steps.${signing?.id}.outputs.key_path }}`);
  expect(steps.find((step) => step.run?.endsWith("signing.ts cleanup"))?.if).toBe("always() && steps.signing.outcome != 'skipped'");
});

test("all builds require a green main push, all three must finish before TestFlight, and publishing comes last", () => {
  expect(run("verify", "ci.yml")).toBe(0);
  expect(run("verify", "ci.yml", { RESULT: "failure" })).not.toBe(0);
  expect(run("verify", "ci.yml", { CI_SHA: "other" })).not.toBe(0);
  for (const build of [jobs.backend, jobs.mac, jobs.ios]) expect(build.needs).toBe("verify");
  expect(jobs.testflight.needs).toEqual(["verify", "backend", "mac", "ios"]);
  expect(jobs.publish.needs).toContain("testflight");
  expect(jobs.publish.steps.at(-1)?.run).toContain("gh release create");
  for (const step of Object.values(jobs).flatMap((value) => value.steps)) if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
});

function backendAssets() {
  const assets = join(dir, "backend/assets");
  releaseAttachments(assets, version, releaseSigner({ HOME: dir }), (target, file) => writeFileSync(file, target));
  return assets;
}

test("the hub image build verifies the notices before including them in the Docker context", () => {
  const assets = backendAssets();
  const bundled = join(dir, "bundled");
  writeFileSync(join(dir, "docker"), `#!/bin/bash\nif [[ $2 == build ]]; then cp "\${!#}/${NOTICES}" "$HOME/bundled"; fi\n`, { mode: 0o700 });
  writeFileSync(join(dir, "skopeo"), `#!/bin/sh\necho '{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'\n`, { mode: 0o700 });
  expect(run("backend", "docker buildx")).toBe(0);
  expect(readFileSync(bundled)).toEqual(readFileSync(join(root, NOTICES)));
  rmSync(bundled);
  rmSync(join(dir, "context"), { recursive: true });
  writeFileSync(join(assets, NOTICES), "corrupt");
  expect(run("backend", "docker buildx")).not.toBe(0);
  expect(existsSync(bundled)).toBe(false);
});

test("a new tag and valid digests are required before shipping both sets of assets with the verified TestFlight build", () => {
  const pack = jobs.mac.steps.find((step) => step.run === "bun run desktop:dist --release");
  expect(pack?.id).toBe("package");
  expect(jobs.mac.steps.find((step) => step.run?.includes("shasum"))?.env?.DMG_PATH).toBe(`\${{ steps.${pack?.id}.outputs.dmg }}`);
  const dest = join(dir, "custom build directory");
  mkdirSync(dest, { recursive: true });
  const path = join(dest, `${name}.dmg`);
  writeFileSync(path, "stapled");
  expect(run("mac", "shasum")).not.toBe(0);
  expect(run("mac", "shasum", { DMG_PATH: path })).toBe(0);
  const digest = createHash("sha256").update("stapled").digest("hex");
  expect(readFileSync(join(dir, "mac", `${name}.dmg.sha256`), "utf8")).toBe(`${digest}  ${name}.dmg\n`);
  const assets = backendAssets();
  expect(run("publish", "matching-refs", { TAG: `v${version}` })).not.toBe(0);
  expect(run("publish", "matching-refs", { IOS_BUILD: "" })).not.toBe(0);
  expect(run("publish", "matching-refs", { COVE_APP_VERSION: "1.2.4" })).not.toBe(0);
  expect(existsSync(join(dir, "upload"))).toBe(false);
  expect(run("publish", "matching-refs")).toBe(0);
  expect(run("publish", "gh release create")).toBe(0);
  const args = readFileSync(join(dir, "upload"), "utf8").trim().split("\n");
  expect(args.slice(0, 3)).toEqual(["release", "create", `v${version}`]);
  expect(args).toContain(join(assets, "cove-linux-x64"));
  expect(args).toContain(join(assets, NOTICES));
  expect(args).toContain(join(dir, "mac", `${name}.dmg`));
  expect(args).toContain(join(dir, "mac", `${name}.dmg.sha256`));
  expect(args).toContain(sha);
  expect(args.at(-1)).toContain("1000.42.1");
  for (const extra of ["other.dmg", "other.dmg.sha256"]) {
    const file = join(dir, "mac", extra);
    writeFileSync(file, "unexpected");
    expect(run("publish", "matching-refs")).not.toBe(0);
    rmSync(file);
  }
  writeFileSync(join(dir, "mac", `${name}.dmg`), "altered");
  expect(run("publish", "matching-refs")).not.toBe(0);
});

test("a partial re-run never re-uploads the previous attempt's iOS archive", () => {
  expect(run("testflight", "ios:testflight")).toBe(0);
  expect(readFileSync(join(dir, "args"), "utf8")).toBe(`run\nios:testflight\n--upload\n${dir}/ios\n`);
  expect(run("testflight", "ios:testflight", { GITHUB_RUN_ATTEMPT: "2" })).toBe(0);
  expect(readFileSync(join(dir, "args"), "utf8")).toBe("run\nios:testflight\n");
});
