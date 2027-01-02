// Run the workflow's real shell with a private PATH. Publishing commands
// cannot reach GitHub, Apple, Docker or the host's credential store.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { releaseAttachments, releaseSigner } from "./backend.js";
import { NOTICES, root } from "./common.js";

const workflowEnv = z.record(z.string(), z.string()).optional();
const workflowStep = z.object({
  id: z.string().optional(),
  if: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  env: workflowEnv,
  with: z.object({ "artifact-ids": z.string().optional() }).optional(),
});
const job = z.object({
  if: z.string(),
  "runs-on": z.string(),
  "timeout-minutes": z.int().positive(),
  environment: z.string().optional(),
  permissions: z.record(z.string(), z.string()),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  env: workflowEnv,
  steps: z.array(workflowStep),
});
const { jobs, on } = z
  .object({
    on: z.strictObject({ workflow_dispatch: z.object({ inputs: z.record(z.string(), z.unknown()) }) }),
    jobs: z.strictObject({ verify: job, backend: job, image: job, mac: job, ios: job, testflight: job, publish: job }),
  })
  .parse(Bun.YAML.parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")));
const ci = z.object({ jobs: z.object({ changes: job.pick({ steps: true }) }) }).parse(Bun.YAML.parse(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8")));
const filter = ci.jobs.changes.steps.find((step) => step.id === "filter")?.run;
if (!filter) throw new Error("Missing CI change detection step");

const version = "1.2.3";
const sha = "a".repeat(40);
const repo = "owner/repository";
const name = "Signed image";
const update = `Cove-${version}-arm64.zip`;
const symbols = `Cove-iOS-${version}-1000.42.1.dSYMs.zip`;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cove-app-workflow-"));
  for (const tool of ["bash", "jq", "shasum", "sha256sum", "mkdir", "cp", "ln"]) symlinkSync(Bun.which(tool)!, join(dir, tool));
  symlinkSync(join(root, "scripts"), join(dir, "scripts"));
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
    INCLUDE_MAC: "true",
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
  ["apple/Package.swift", "true", "false"],
  ["docs/README.md", "false", "false"],
  [".github/workflows/release.yml", "false", "true"],
])("CI filters a large push starting with %s", (first, apple, backend) => {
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
  expect(outputs).toContain(`covekit=${apple}`);
  expect(outputs).toContain(`design=${apple}`);
  expect(outputs).toContain(`backend=${backend}`);
});

test("the root test command runs each suite once and isolates desktop files", () => {
  const cwd = join(dir, "checkout");
  const desktop = ["desktop/test/data-lists.test.ts", "desktop/test/terminal-input.test.ts"];
  const files = ["backend/test/hub.test.ts", ...desktop, "scripts/release/desktop.test.ts", "tools/mock-hub/test/hub.test.ts"];
  for (const file of files) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    // Both desktop files mark their global so sharing fails in either order, regardless of machine speed.
    writeFileSync(
      path,
      `
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
test("${file}", () => {
  if ("${file}".startsWith("desktop/")) {
    expect(globalThis.desktopFile).toBeUndefined();
    globalThis.desktopFile = import.meta.file;
  }
  appendFileSync("ran", "${file}\\n");
});
`,
    );
  }
  for (const file of ["package.json", "scripts/test.sh"]) copyFileSync(join(root, file), join(cwd, file));
  function runTests(...args: string[]) {
    const ran = join(cwd, "ran");
    writeFileSync(ran, "");
    const result = Bun.spawnSync([process.execPath, "run", "test", ...args], { cwd });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return readFileSync(ran, "utf8").trim().split("\n").sort();
  }
  expect(runTests()).toEqual(files);
  expect(runTests("-t", "^desktop/")).toEqual(desktop);
});

test("only the owner can dispatch a release and only the final job can write", () => {
  expect(Object.keys(on.workflow_dispatch.inputs).sort()).toEqual(["mac", "version"]);
  expect(on.workflow_dispatch.inputs.mac).toMatchObject({ type: "boolean", default: true });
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

test.each(["backend", "mac", "ios", "testflight"] as const)("%s selects Xcode 27.2 before any build or signing step and rejects a missing or different Xcode", (key) => {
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

test("backend signing runs even without the Mac app, using only the Developer ID export and cleaning up before staging", () => {
  const { steps } = jobs.backend;
  const signing = steps.findIndex((step) => step.run?.endsWith("signing.ts backend"));
  const build = steps.findIndex((step) => step.run?.includes("backend:dist"));
  const cleanup = steps.findIndex((step) => step.run?.endsWith("signing.ts cleanup"));
  expect(signing).toBeGreaterThan(-1);
  expect(steps[signing]?.if).toBeUndefined();
  expect(steps[signing]?.id).toBe("signing");
  expect(steps[signing]?.env).toEqual({ COVE_MAC_P12_BASE64: `\${{ secrets.COVE_MAC_P12_BASE64 }}`, COVE_MAC_P12_PASSWORD: `\${{ secrets.COVE_MAC_P12_PASSWORD }}` });
  expect(build).toBeGreaterThan(signing);
  expect(steps[build]?.env).toMatchObject({
    CSC_KEYCHAIN: `\${{ steps.signing.outputs.keychain_path }}`,
    DEVELOPMENT_TEAM: `\${{ vars.DEVELOPMENT_TEAM }}`,
    COVE_BUNDLE_ID_PREFIX: `\${{ vars.COVE_BUNDLE_ID_PREFIX }}`,
  });
  expect(cleanup).toBeGreaterThan(build);
  expect(steps[cleanup]?.if).toBe("always() && steps.signing.outcome != 'skipped'");
  expect(cleanup).toBeLessThan(steps.findIndex((step) => step.run?.includes("stage.ts seal backend")));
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

test("all builds require a green main push, every selected build must succeed before TestFlight, and publishing comes last", () => {
  expect(run("verify", "ci.yml")).toBe(0);
  expect(run("verify", "ci.yml", { RESULT: "failure" })).not.toBe(0);
  expect(run("verify", "ci.yml", { CI_SHA: "other" })).not.toBe(0);
  for (const build of [jobs.backend, jobs.mac, jobs.ios]) expect(build.needs).toBe("verify");
  expect(jobs.backend.if).toBe("github.triggering_actor == github.repository_owner");
  expect(jobs.image.needs).toEqual(["verify", "backend"]);
  expect(jobs.image.steps.find((step) => step.with?.["artifact-ids"])?.with?.["artifact-ids"]).toBe(`\${{ needs.backend.outputs.artifact }}`);
  expect(jobs.mac.if).toBe("github.triggering_actor == github.repository_owner && inputs.mac");
  for (const [job, required] of [
    [jobs.testflight, "ios"],
    [jobs.publish, "testflight"],
  ] as const) {
    expect(job.needs).toEqual(["verify", "backend", "image", "mac", required]);
    expect(job.if).toBe(
      "github.triggering_actor == github.repository_owner && !cancelled() && needs.verify.result == 'success' && needs.backend.result == 'success' && needs.image.result == 'success' && " +
        `needs.${required}.result == 'success' && (!inputs.mac || needs.mac.result == 'success')`,
    );
  }
  expect(jobs.publish.steps.at(-1)?.run).toContain("gh release create");
  for (const step of Object.values(jobs).flatMap((value) => value.steps)) if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
});

test("publishing downloads and opens the Mac artifact only when requested", () => {
  expect(jobs.publish.env?.INCLUDE_MAC).toBe(`\${{ inputs.mac }}`);
  const downloads = jobs.publish.steps.filter((step) => step.uses?.startsWith("actions/download-artifact@"));
  expect(downloads.map((step) => [step.if, step.with?.["artifact-ids"]])).toEqual([
    [undefined, `\${{ needs.backend.outputs.artifact }}`],
    [undefined, `\${{ needs.image.outputs.artifact }}`],
    [undefined, `\${{ needs.testflight.outputs.symbols }}`],
    ["inputs.mac", `\${{ needs.mac.outputs.artifact }}`],
  ]);
  writeFileSync(join(dir, "bun"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/calls"\n');
  const calls = join(dir, "calls");
  expect(run("publish", "stage.ts open", { INCLUDE_MAC: "false" })).toBe(0);
  expect(readFileSync(calls, "utf8")).toBe("scripts/release/stage.ts open backend\nscripts/release/stage.ts open image\nscripts/release/stage.ts open symbols\n");
  rmSync(calls);
  expect(run("publish", "stage.ts open")).toBe(0);
  expect(readFileSync(calls, "utf8")).toBe("scripts/release/stage.ts open backend\nscripts/release/stage.ts open image\nscripts/release/stage.ts open symbols\nscripts/release/stage.ts open mac\n");
});

function backendAssets() {
  const assets = join(dir, "backend/assets");
  releaseAttachments(assets, version, releaseSigner({ HOME: dir }), (target, file) => writeFileSync(file, target));
  mkdirSync(join(dir, "symbols"));
  writeFileSync(join(dir, "symbols", symbols), "symbols");
  return assets;
}

test("the hub image build verifies the notices before including them in the Docker context", () => {
  const assets = backendAssets();
  const bundled = join(dir, "bundled");
  writeFileSync(join(dir, "docker"), `#!/bin/bash\nif [[ $2 == build ]]; then cp "\${!#}/${NOTICES}" "$HOME/bundled"; fi\n`, { mode: 0o700 });
  writeFileSync(join(dir, "skopeo"), `#!/bin/sh\necho '{"manifests":[{"platform":{"os":"linux","architecture":"amd64"}},{"platform":{"os":"linux","architecture":"arm64"}}]}'\n`, { mode: 0o700 });
  expect(run("image", "docker buildx")).toBe(0);
  expect(readFileSync(bundled)).toEqual(readFileSync(join(root, NOTICES)));
  rmSync(bundled);
  rmSync(join(dir, "context"), { recursive: true });
  rmSync(join(dir, "image"), { recursive: true });
  writeFileSync(join(assets, NOTICES), "corrupt");
  expect(run("image", "docker buildx")).not.toBe(0);
  expect(existsSync(bundled)).toBe(false);
});

test("only the two release signing steps read the Ed25519 key and the Mac step signs the packaged bytes", () => {
  const readers = Object.entries(jobs).flatMap(([key, job]) => job.steps.filter((step) => step.env?.COVE_RELEASE_SIGNING_KEY).map((step) => [key, job.environment, step.run]));
  expect(readers).toEqual([
    ["backend", "release", 'bash scripts/release/with-key.sh bun run backend:dist --dry-run "$RUNNER_TEMP/backend/assets" --version "$COVE_APP_VERSION"'],
    ["mac", "release", "bash scripts/release/with-key.sh bun --conditions=source scripts/release/sign-zip.ts"],
  ]);
  const sign = jobs.mac.steps.findIndex((step) => step.run?.includes("sign-zip.ts"));
  expect(sign).toBeGreaterThan(jobs.mac.steps.findIndex((step) => step.id === "package"));
  expect(sign).toBeLessThan(jobs.mac.steps.findIndex((step) => step.run?.includes("shasum")));
  expect(jobs.mac.steps[sign]?.env?.ZIP_PATH).toBe(`\${{ steps.package.outputs.zip }}`);
  for (const tool of ["mktemp", "rm"]) symlinkSync(Bun.which(tool)!, join(dir, tool));
  rmSync(join(dir, "bun"));
  symlinkSync(process.execPath, join(dir, "bun"));
  const signer = releaseSigner({ HOME: dir });
  const zip = join(dir, update);
  writeFileSync(zip, "verified");
  expect(run("mac", "sign-zip.ts", { ZIP_PATH: zip })).not.toBe(0);
  const key = readFileSync(join(dir, ".config/cove/release-ed25519.pem"), "utf8");
  const signed = runShell("mac", "sign-zip.ts", { ZIP_PATH: zip, COVE_RELEASE_SIGNING_KEY: key });
  expect(signed.exitCode).toBe(0);
  expect(readFileSync(`${zip}.sshsig`, "utf8")).toBe(signer.signSsh(createHash("sha256").update("verified").digest()));
  expect(readdirSync(dir).filter((file) => file.startsWith("signing-"))).toEqual([]);
});

function macAssets() {
  const dest = join(dir, "custom build directory");
  mkdirSync(dest, { recursive: true });
  const path = join(dest, `${name}.dmg`);
  writeFileSync(path, "stapled");
  const zip = join(dest, update);
  writeFileSync(zip, "verified");
  writeFileSync(`${zip}.sshsig`, "signature");
  expect(run("mac", "shasum", { DMG_PATH: path, ZIP_PATH: zip })).toBe(0);
  return join(dir, "mac", `${name}.dmg`);
}

test("the Mac build checksums the final packaged DMG", () => {
  const pack = jobs.mac.steps.find((step) => step.run === "bun run desktop:dist --release");
  expect(pack?.id).toBe("package");
  expect(jobs.mac.steps.find((step) => step.run?.includes("shasum"))?.env?.DMG_PATH).toBe(`\${{ steps.${pack?.id}.outputs.dmg }}`);
  expect(run("mac", "shasum")).not.toBe(0);
  const dmg = macAssets();
  const digest = createHash("sha256").update("stapled").digest("hex");
  expect(readFileSync(`${dmg}.sha256`, "utf8")).toBe(`${digest}  ${name}.dmg\n`);
});

test.each([true, false])("publishing requires a fresh tag, verified iOS build and valid backend assets with mac=%p", (mac) => {
  const assets = backendAssets();
  if (mac) macAssets();
  const env = { INCLUDE_MAC: String(mac) };
  expect(run("publish", "matching-refs", { ...env, IOS_BUILD: "" })).not.toBe(0);
  // The symbols must be those of the build that was uploaded.
  expect(run("publish", "matching-refs", { ...env, IOS_BUILD: "1000.42.2" })).not.toBe(0);
  expect(run("publish", "matching-refs", { ...env, COVE_APP_VERSION: "1.2.4" })).not.toBe(0);
  const binary = join(assets, "cove-macos-arm64");
  const original = readFileSync(binary);
  writeFileSync(binary, "corrupt");
  expect(run("publish", "matching-refs", env)).not.toBe(0);
  expect(existsSync(join(dir, "release"))).toBe(false);
  writeFileSync(binary, original);
  expect(run("publish", "matching-refs", { ...env, TAG: `v${version}` })).not.toBe(0);
  expect(existsSync(join(dir, "upload"))).toBe(false);
});

test.each([true, false])("publishing uploads exactly the selected assets and matching notes with mac=%p", (mac) => {
  const assets = backendAssets();
  const expected = readdirSync(assets);
  expect(expected).toEqual(expect.arrayContaining(["cove-windows-x64", "cove-windows-x64.sig", "cove-windows-x64.sshsig"]));
  writeFileSync(join(assets, "unlisted.dmg"), "outside the backend manifest");
  if (mac) {
    macAssets();
    expected.push(`${name}.dmg`, `${name}.dmg.sha256`, update, `${update}.sshsig`);
  }
  expected.push(symbols);
  const env = { INCLUDE_MAC: String(mac) };
  expect(run("publish", "matching-refs", env)).toBe(0);
  expect(run("publish", "gh release create", env)).toBe(0);
  const args = readFileSync(join(dir, "upload"), "utf8").trim().split("\n");
  expect(args.slice(0, 3)).toEqual(["release", "create", `v${version}`]);
  expect(args.slice(3, args.indexOf("--repo")).sort()).toEqual(expected.map((file) => join(dir, "release", file)).sort());
  expect(args).toContain(sha);
  expect(args.slice(-2)).toEqual(["--notes-file", join(dir, "notes.md")]);
  const notes = readFileSync(join(dir, "notes.md"), "utf8").trim();
  if (mac) {
    expect(notes).toContain(`Cove ${version} · hub, node and Mac (Apple silicon) · iOS on internal TestFlight, build 1000.42.1`);
    expect(notes).toContain("0.1.3 or earlier");
  } else {
    expect(notes).toContain(`Cove ${version} · hub and node · iOS on internal TestFlight, build 1000.42.1`);
    expect(notes).toContain("This release has no Mac app.");
    expect(notes).toContain(`https://github.com/${repo}/blob/v${version}/README.md#build-from-source`);
  }
});

test("a release with the Mac app requires one intact DMG and its checksum", () => {
  backendAssets();
  expect(run("publish", "matching-refs")).not.toBe(0);
  const dmg = macAssets();
  expect(run("publish", "matching-refs", { INCLUDE_MAC: "" })).not.toBe(0);
  for (const missing of [update, `${update}.sshsig`]) {
    const file = join(dir, "mac", missing);
    rmSync(file);
    expect(run("publish", "matching-refs")).not.toBe(0);
    writeFileSync(file, "restored");
  }
  for (const extra of ["other.dmg", "other.dmg.sha256", "other.zip", "other.zip.sshsig"]) {
    const file = join(dir, "mac", extra);
    writeFileSync(file, "unexpected");
    expect(run("publish", "matching-refs")).not.toBe(0);
    rmSync(file);
  }
  rmSync(dmg);
  expect(run("publish", "matching-refs")).not.toBe(0);
  writeFileSync(dmg, "altered");
  expect(run("publish", "matching-refs")).not.toBe(0);
  writeFileSync(dmg, "stapled");
  rmSync(`${dmg}.sha256`);
  expect(run("publish", "matching-refs")).not.toBe(0);
  expect(existsSync(join(dir, "release"))).toBe(false);
});

test("a partial re-run never re-uploads the previous attempt's iOS archive", () => {
  // The symbols follow the archive that is uploaded, whichever run built it.
  expect(jobs.testflight.steps.find((step) => step.id === "distribute")?.run).toContain('COVE_IOS_SYMBOLS="$RUNNER_TEMP/symbols"');
  expect(run("testflight", "ios:testflight")).toBe(0);
  expect(readFileSync(join(dir, "args"), "utf8")).toBe(`run\nios:testflight\n--upload\n${dir}/ios\n`);
  expect(run("testflight", "ios:testflight", { GITHUB_RUN_ATTEMPT: "2" })).toBe(0);
  expect(readFileSync(join(dir, "args"), "utf8")).toBe("run\nios:testflight\n");
});
