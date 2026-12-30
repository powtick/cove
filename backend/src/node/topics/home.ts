// Generated homes are user-owned after the first launch. Only untouched, freshly generated trees may be reclaimed.
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isJsonObject, type JsonValue } from "@agent-bridge/protocol";
import * as z from "zod";
import { topicHomeReason } from "../../ops/errors.js";
import type { CommandRunner } from "../../platform/process.js";
import { errnoCode } from "../../platform/safe-fs.js";
import { GIT_INSPECT_TIMEOUT_MS } from "../../shared/constants.js";
import { HomeRequest } from "../../shared/topic-home.js";
import type { OpCallOutcome } from "../hub-link/control.js";
import type { WorktreeOps } from "../worktrees/ops.js";
import { initialFiles } from "./template.js";
import { fingerprint, plainDirectory, receivePart, streamTree, treeBytes } from "./tree.js";

async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (errnoCode(error) === "ENOENT") return false;
      throw error;
    },
  );
}

async function initialize(path: string, name: string, runner: CommandRunner) {
  for (const dir of ["plans", "conclusions", "outputs", ".claude"]) await mkdir(join(path, dir));
  for (const [file, text] of Object.entries(initialFiles(name))) await writeFile(join(path, file), text, { flag: "wx" });
  const git = (...args: string[]) => runner.exec("git", ["-C", path, ...args], { timeoutMs: GIT_INSPECT_TIMEOUT_MS });
  const init = await git("init", "-q");
  if (init.notFound || init.exitCode === 127) return;
  if (init.exitCode !== 0) throw new Error("git_init");
  const identity = (await git("var", "GIT_AUTHOR_IDENT")).exitCode === 0 ? [] : ["-c", "user.name=Cove", "-c", "user.email=cove@localhost"];
  if ((await git("add", "-f", "--", ".")).exitCode !== 0 || (await git(...identity, "commit", "--no-gpg-sign", "-qm", "Initialize topic")).exitCode !== 0) throw new Error("git_commit");
}

interface Incoming {
  path: string;
  dirs: Map<string, number>;
  modes: Map<string, number>;
}

export class TopicHomes {
  readonly #home: string;
  readonly #runner: CommandRunner;
  readonly #projects: Pick<WorktreeOps, "registerDirectory" | "removeRepo">;
  readonly #out = new Map<string, ReturnType<typeof streamTree>>();
  readonly #in = new Map<string, Incoming>();

  constructor(home: string, runner: CommandRunner, projects: Pick<WorktreeOps, "registerDirectory" | "removeRepo">) {
    this.#home = home;
    this.#runner = runner;
    this.#projects = projects;
  }

  async call(raw: JsonValue): Promise<OpCallOutcome> {
    const request = HomeRequest.safeParse(raw);
    if (!request.success) return { ok: false, error: { name: "invalid_params", retryable: false } };
    try {
      const base = join(await realpath(this.#home), ".cove", "topics");
      await mkdir(base, { recursive: true, mode: 0o700 });
      await plainDirectory(base);
      return { ok: true, result: await this.#step(base, request.data) };
    } catch (error) {
      const reason = topicHomeReason(errnoCode(error) ?? (error instanceof Error ? error.message : undefined));
      return { ok: false, error: { name: "topic_home_failed", retryable: true, reason } };
    }
  }

  async #step(base: string, { topic, transfer, step }: HomeRequest): Promise<JsonValue> {
    const key = `${topic}:${transfer}`,
      path = join(base, topic);
    switch (step.action) {
      case "ensure":
        return this.#ensure(path, step);
      case "discard": {
        if ((await fingerprint(path, true)) !== step.fingerprint) return { discarded: false };
        const removed = await this.#projects.removeRepo({ workspace: step.workspace });
        if (!removed.ok || (await fingerprint(path, true)) !== step.fingerprint) return { discarded: false };
        await rm(path, { recursive: true });
        return { discarded: true };
      }
      case "send": {
        const current = this.#out.get(key);
        const size = current !== undefined ? {} : { total_bytes: await treeBytes(path) };
        const stream = current ?? streamTree(path, false, await windowsModes(path));
        this.#out.set(key, stream);
        const item = await stream.next();
        if (!item.done) return { ...size, part: item.value };
        this.#out.delete(key);
        // A writer may have touched an earlier file after its last chunk.
        if (item.value !== (await fingerprint(path, false, await windowsModes(path)))) throw new Error("source_changed");
        return { ...size, digest: item.value };
      }
      case "receive": {
        const staging = await this.#staging(path, key);
        await receivePart(staging.path, step.part);
        if (step.part.kind === "dir") staging.dirs.set(step.part.path, step.part.mode);
        if (process.platform === "win32") staging.modes.set(step.part.path, step.part.mode);
        return {};
      }
      case "install": {
        const staging = await this.#staging(path, key);
        await install(path, staging, step.digest);
        this.#in.delete(key);
        return this.#register(path);
      }
      case "verify":
        if (step.digest !== (await fingerprint(path, false, await windowsModes(path)))) throw new Error("source_changed");
        return {};
      case "abort":
        return this.#abort(key);
    }
  }

  async #staging(path: string, key: string): Promise<Incoming> {
    const current = this.#in.get(key);
    if (current) return current;
    const staging = { path: await mkdtemp(`${path}.incoming-`), dirs: new Map<string, number>(), modes: new Map<string, number>() };
    this.#in.set(key, staging);
    return staging;
  }

  async #ensure(path: string, step: { name: string; existing: boolean; required?: boolean | undefined }) {
    if (await exists(path)) {
      await plainDirectory(path);
      if (!step.existing) throw new Error("already_exists");
      return this.#register(path);
    }
    if (step.required) throw new Error("missing_home");
    const temp = await mkdtemp(`${path}.initial-`);
    try {
      await initialize(temp, step.name, this.#runner);
      if (await exists(path)) throw new Error("already_exists");
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { recursive: true, force: true });
      throw error;
    }
    const project = await this.#register(path);
    return { ...project, fingerprint: await fingerprint(path, true) };
  }

  async #register(path: string) {
    const added = await this.#projects.registerDirectory(path);
    const workspace = added.ok && isJsonObject(added.result) ? added.result.workspace : undefined;
    if (!isJsonObject(workspace) || typeof workspace.id !== "string") throw new Error("register_failed");
    return { path, workspace: workspace.id };
  }

  async #abort(key: string) {
    this.#out.delete(key);
    const temp = this.#in.get(key);
    this.#in.delete(key);
    if (temp) await rm(temp.path, { recursive: true, force: true });
    return {};
  }

  async disconnect() {
    this.#out.clear();
    for (const key of this.#in.keys()) await this.#abort(key);
  }
}

// Windows has no POSIX executable bits. Retain them outside the user's tree for a return trip.
async function windowsModes(path: string) {
  if (process.platform !== "win32" || !(await exists(`${path}.modes`))) return new Map<string, number>();
  const modes = z.array(z.tuple([z.string(), z.int().min(0).max(511)])).parse(JSON.parse(await readFile(`${path}.modes`, "utf8")));
  return new Map(modes);
}

async function install(path: string, staging: Incoming, digest: string) {
  for (const [dir, mode] of [...staging.dirs].reverse()) await chmod(join(staging.path, dir), mode);
  if ((await fingerprint(staging.path, false, staging.modes)) !== digest) throw new Error("verification_failed");
  await swapHome(path, staging, process.platform);
}

export async function swapHome(path: string, staging: Pick<Incoming, "path" | "modes">, platform: NodeJS.Platform) {
  const modes = path + ".modes";
  const backup = (await exists(path)) ? await mkdtemp(`${path}.previous-`) : undefined;
  if (backup) await rename(path, join(backup, "home"));
  let saved: string | undefined;
  let installed = false;
  try {
    if (platform === "win32") {
      if (await exists(modes)) {
        const previous = join(backup ?? (await mkdtemp(`${path}.previous-`)), "modes");
        await rename(modes, previous);
        saved = previous;
      }
      await writeFile(modes, JSON.stringify([...staging.modes]), { flag: "wx" });
      installed = true;
    }
    await rename(staging.path, path);
  } catch (error) {
    try {
      if (installed) await rm(modes, { force: true });
      if (saved) await rename(saved, modes);
    } finally {
      if (backup && !(await exists(path))) await rename(join(backup, "home"), path);
    }
    throw error;
  }
}
