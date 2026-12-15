// The recording sandbox's argument lists and macOS profile, on both
// platforms, without running anything: the recorder passes these verbatim
// to bubblewrap and sandbox-exec.
import { expect, test } from "bun:test";

import { macosProfile, type SandboxPaths, sandboxPlan, sbplString } from "../src/record/sandbox.js";

const PATHS: SandboxPaths = {
  platform: "linux",
  lab: "/tmp/abp-lab/step3",
  labReal: "/tmp/abp-lab/step3",
  home: "/home/user",
  profile: "/tmp/abp-lab/step3/.claude.sandbox.sb",
  tmp: "/tmp/abp-lab/step3/tmp",
  hiddenDirs: ["/home/user/.claude", "/home/user/.config"],
  hiddenFiles: ["/home/user/.gitconfig", "/home/user/.codex/auth.json"],
  local: true,
};

test("Linux runs under bubblewrap with a private /tmp, the hidden paths emptied and ~/.local read-only", () => {
  const plan = sandboxPlan(PATHS);
  expect(plan.profile).toBeUndefined();
  expect(plan.env).toEqual({ TMPDIR: PATHS.tmp });
  expect(plan.argv).toEqual([
    "bwrap",
    "--dev-bind",
    "/",
    "/",
    "--die-with-parent",
    "--tmpfs",
    "/tmp",
    "--bind",
    PATHS.lab,
    PATHS.lab,
    "--tmpfs",
    "/home/user/.claude",
    "--tmpfs",
    "/home/user/.config",
    "--ro-bind",
    "/dev/null",
    "/home/user/.gitconfig",
    "--ro-bind",
    "/dev/null",
    "/home/user/.codex/auth.json",
    "--ro-bind",
    "/home/user/.local",
    "/home/user/.local",
    "--",
  ]);
});

test("macOS runs under sandbox-exec with a profile hiding the same paths, the host's temp directories and the keychain", () => {
  const paths: SandboxPaths = { ...PATHS, platform: "darwin", lab: "/tmp/abp-lab/step3", labReal: "/private/tmp/abp-lab/step3", profile: "/private/tmp/abp-lab/step3/.claude.sandbox.sb" };
  const plan = sandboxPlan(paths);
  expect(plan.argv).toEqual(["/usr/bin/sandbox-exec", "-f", paths.profile]);
  expect(plan.env).toEqual({ TMPDIR: paths.tmp });
  const profile = plan.profile ?? "";
  for (const dir of paths.hiddenDirs) expect(profile).toContain(`(deny file-read* file-write* (subpath ${sbplString(dir)}))`);
  for (const file of paths.hiddenFiles) expect(profile).toContain(`(deny file-read* file-write* (literal ${sbplString(file)}))`);
  expect(profile).toContain(`(deny file-write* (subpath "/home/user/.local"))`);
  expect(profile).toContain(`(deny file-read* file-write* (subpath "/private/tmp"))`);
  expect(profile).toContain(`(deny file-read* file-write* (subpath "/private/var/folders"))`);
  expect(profile).toContain(`(allow file-read-metadata (literal "/private/tmp"))`);
  expect(profile).toContain(`(allow file-read-metadata (literal "/private/tmp/abp-lab"))`);
  expect(profile).toContain(`(allow file-read* file-write* (subpath "/private/tmp/abp-lab/step3"))`);
  for (const service of ["com.apple.securityd.xpc", "com.apple.securityd"]) expect(profile).toContain(`(deny mach-lookup (global-name "${service}"))`);
  expect(profile).not.toContain("com.apple.SecurityServer");
  // Rules apply in order, last match first: the lab's allow comes after the host /tmp's deny.
  expect(profile.indexOf(`"/private/tmp"))`)).toBeLessThan(profile.indexOf(`"/private/tmp/abp-lab/step3"))`));
  expect(profile).toContain(`(allow file-read* file-write* (subpath "/tmp/abp-lab/step3"))`);
});

test("a macOS profile escapes every hidden path in its rules", () => {
  const paths: SandboxPaths = {
    ...PATHS,
    platform: "darwin",
    home: '/Users/a "b"\\c',
    hiddenDirs: [...PATHS.hiddenDirs, '/Users/a "b"\\c/Library/Keychains'],
    profile: "/tmp/x",
  };
  const profile = macosProfile(paths);
  expect(profile).toContain(`(deny file-read* file-write* (subpath "/Users/a \\"b\\"\\\\c/Library/Keychains"))`);
  expect(sbplString('a"b\\c')).toBe('"a\\"b\\\\c"');
  expect(macosProfile({ ...paths, hiddenDirs: PATHS.hiddenDirs })).not.toContain("Keychains");
});

test("only an inline macOS policy with a dedicated lab can provide lab-only writes", () => {
  const paths: SandboxPaths = { ...PATHS, platform: "darwin", labReal: "/private/tmp/abp-lab/step3", macosLabOnly: true };
  const plan = sandboxPlan(paths);
  expect(plan.labOnly).toBe(true);
  expect(plan.argv.slice(0, 2)).toEqual(["/usr/bin/sandbox-exec", "-p"]);
  const profile = plan.argv[2]!;
  expect(profile).toContain('(deny file-read* file-write* (subpath "/home/user"))');
  expect(profile).toContain('(deny file-write* (subpath "/"))');
  expect(profile).toContain('(allow file-read* file-write* (subpath "/private/tmp/abp-lab/step3"))');
  expect(profile.indexOf("(deny file-write*")).toBeLessThan(profile.indexOf("(allow file-read* file-write*"));
  expect(profile).not.toContain('(subpath "/tmp/abp-lab/step3")');
  expect(() => sandboxPlan({ ...paths, labReal: "/private/tmp" })).toThrow("dedicated");
  expect(sandboxPlan({ ...paths, macosLabOnly: false }).labOnly).toBeUndefined();
  expect(sandboxPlan({ ...paths, platform: "linux" }).labOnly).toBeUndefined();
});
