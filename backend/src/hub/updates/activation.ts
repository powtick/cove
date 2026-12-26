// The stable launcher owns bin/cove. The worker can only prepare a trial; promotion follows a ready message.
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "../../platform/process.js";
import { isReleaseVersion, type ReleaseTarget } from "../../shared/release.js";
import { type ReleaseStore, stageHubUpgrade } from "./releases.js";

interface TrialOptions {
  readonly bin: string;
  readonly store: ReleaseStore;
  readonly publicKeyPem: string | undefined;
  readonly version: string;
  readonly target: ReleaseTarget | undefined;
  readonly runner: CommandRunner;
  /** Runs the new program's migrations while this hub goes on serving. */
  readonly migrate?: (program: string) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }>;
}

const STAGING = ".staging-";

export async function prepareTrial({ bin, store, publicKeyPem, version, target, runner, migrate }: TrialOptions) {
  if (!isReleaseVersion(version) || !target || !publicKeyPem) return { ok: false as const, error: "release_unavailable" };
  await mkdir(bin, { recursive: true });
  const staging = await mkdtemp(join(bin, STAGING));
  try {
    const result = await stageHubUpgrade({
      version,
      target,
      store,
      publicKeyPem,
      binPath: join(staging, "cove"),
      probeBinary: async (path, expected) => {
        const probe = await runner.exec(path, ["version"], { timeoutMs: 5000 });
        return { ok: probe.exitCode === 0 && probe.stdout.trim() === expected };
      },
    });
    if (!result.ok) return result;
    // Not yet `trial/`: a hub that stops in the middle of this starts again as the version it was.
    const migrated = await migrate?.(join(staging, "cove"));
    if (migrated?.ok === false) return migrated;
    await writeFile(join(staging, "version"), version);
    await rename(staging, join(bin, "trial"));
    return result;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** The promoted executable: a trial moves here once it is healthy. */
export function activeExecutable(bin: string): string {
  return join(bin, "cove");
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}

/** A crash before promotion leaves the previous executable in place. After promotion bin/cove is the healthy build. */
export async function hubExecutable(bin: string, fallback: readonly string[]) {
  // No hub runs now: what an update left half-way is of no use.
  for (const name of await readdir(bin).catch(() => [])) if (name.startsWith(STAGING)) await rm(join(bin, name), { recursive: true, force: true });
  const trial = join(bin, "trial");
  const candidate = join(trial, "cove");
  const active = activeExecutable(bin);
  if (await exists(candidate)) {
    const expected = await readFile(join(trial, "version"), "utf8");
    return {
      argv: [candidate],
      expected,
      async confirm() {
        const previous = (await exists(active)) ? active : fallback.length === 1 ? fallback[0] : undefined;
        if (previous) {
          await copyFile(previous, active + ".prev.new");
          await rename(active + ".prev.new", active + ".prev");
        }
        await rename(candidate, active);
        await rm(trial, { recursive: true, force: true }).catch(() => undefined);
      },
      reject: () => rm(trial, { recursive: true, force: true }),
    };
  }
  if (await exists(trial)) await rm(trial, { recursive: true });
  return { argv: (await exists(active)) ? [active] : fallback };
}
