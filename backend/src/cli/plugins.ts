// The two `cove plugin` commands that work on files here: writing a library, and installing from a folder or a clone.
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";
import * as z from "zod";

import { OPS, PluginManifestSchema, type PluginOffer, type PluginSource } from "../ops/index.js";
import type { CommandRunner } from "../platform/process.js";
import { PLUGIN_CLONE_TIMEOUT_MS } from "../shared/constants.js";
import { PLUGIN_FOLDER_TOO_LARGE, packPluginFolder } from "../shared/plugin-folder.js";
import type { CliAction } from "./actions.js";
import type { CliError } from "./output.js";
import library from "./plugin-library.json" with { type: "json" };
import type { CliCaller } from "./wait.js";

type Done = { readonly ok: true; readonly result: JsonValue } | { readonly ok: false; readonly error: CliError };

const EXAMPLE = "plugins/notes/";
const LIBRARY_FILE = "cove-library.json";

function refused(message: string): Done {
  return { ok: false, error: { name: "invalid_params", retryable: false, message } };
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The example's files, under the new plugin's own id and name. */
function pluginFiles(id: string, name: string | undefined): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const [path, text] of Object.entries(library.files)) {
    if (!path.startsWith(EXAMPLE)) continue;
    const target = `plugins/${id}/${path.slice(EXAMPLE.length)}`;
    if (path.endsWith("cove-plugin.json")) {
      const manifest = z.looseObject({}).parse(JSON.parse(text));
      files.set(target, Buffer.from(`${JSON.stringify({ ...manifest, id, name: name ?? id }, null, 2)}\n`));
    } else files.set(target, Buffer.from(text, path.endsWith(".png") ? "base64" : "utf8"));
  }
  return files;
}

/** Writes the example library into an empty folder, or one more plugin into a library. */
export async function newPlugin({ folder, id = "notes", name }: Extract<CliAction, { kind: "plugin_new" }>): Promise<Done> {
  if (!PluginManifestSchema.shape.id.safeParse(id).success) return refused("--id takes at most 20 lower-case letters, digits and -, starting with a letter");
  const isLibrary = await exists(join(folder, LIBRARY_FILE));
  const inside = await readdir(folder).catch(() => []);
  if (!isLibrary && inside.some((entry) => entry !== ".git")) return refused(`${folder} is not empty and has no ${LIBRARY_FILE}`);
  if (await exists(join(folder, "plugins", id))) return refused(`plugins/${id} is there already; choose another --id`);
  const files = pluginFiles(id, name);
  if (!isLibrary) for (const [path, text] of Object.entries(library.files)) if (!path.startsWith("plugins/")) files.set(path, Buffer.from(text));
  for (const [path, bytes] of files) {
    const target = join(folder, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return { ok: true, result: { folder, files: [...files.keys()].sort() } };
}

interface Offered {
  readonly offers: readonly PluginOffer[];
  readonly source: (path: string) => PluginSource;
}

type Reply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: CliError };

async function ask<T>(call: CliCaller, op: string, params: JsonObject, schema: z.ZodType<T>, files?: readonly string[]): Promise<Reply<T>> {
  const reply = await call.call(op, params, files);
  if (!reply.ok) return reply;
  const parsed = schema.safeParse(reply.result);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { name: "internal", retryable: false, message: `malformed ${op} result` } };
}

async function fromFolder(call: CliCaller, folder: string): Promise<Reply<Offered>> {
  const temporary = await mkdtemp(join(tmpdir(), "cove-plugin-"));
  try {
    const file = join(temporary, "plugin.tar.gz");
    await writeFile(file, await packPluginFolder(folder));
    // The node uploads the file and puts its `ref` in as `package`.
    const read = await ask(call, "plugin/preview", { package: "upload" }, OPS["plugin/preview"].result, [file]);
    if (!read.ok) return read;
    const { offers, package: ref } = read.value;
    return { ok: true, value: { offers, source: (path) => ({ from: "package", package: ref, path }) } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: { name: message === PLUGIN_FOLDER_TOO_LARGE ? "attachment_too_large" : "invalid_params", retryable: false, message } };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function fromRepository(call: CliCaller, url: string, requestId: string): Promise<Reply<Offered>> {
  const read = await ask(call, "plugin/library_add", { request_id: `${requestId}-library`, url }, OPS["plugin/library_add"].result);
  if (!read.ok) return read;
  const { id, offers } = read.value.library;
  return { ok: true, value: { offers, source: (path) => ({ from: "library", library: id, path }) } };
}

/** What this device can clone with its own git sign-in: the hub has none, so it only reads public repositories. */
export interface GitHere {
  readonly runner: CommandRunner;
  readonly env: Readonly<Record<string, string>>;
}

async function fromClone(call: CliCaller, url: string, git: GitHere): Promise<Reply<Offered>> {
  const temporary = await mkdtemp(join(tmpdir(), "cove-plugin-"));
  try {
    const folder = join(temporary, "repository");
    // Nobody may be there to answer a question of git's.
    const env = { ...git.env, GIT_TERMINAL_PROMPT: "0" };
    const done = await git.runner.exec("git", ["clone", "--quiet", "--depth", "1", "--", url, folder], { env, timeoutMs: PLUGIN_CLONE_TIMEOUT_MS });
    if (done.exitCode === 0) return await fromFolder(call, folder);
    const reason = done.notFound ? "git is not installed on this device" : done.timedOut ? "git took too long" : (done.stderr.trim().split("\n").at(-1) ?? "git failed");
    return { ok: false, error: { name: "library_unreachable", retryable: true, message: `git clone: ${reason}` } };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** The hub reads a public repository itself and later finds its updates; any other is cloned here. */
async function fromAddress(call: CliCaller, url: string, requestId: string, git: GitHere): Promise<Reply<Offered>> {
  if (!/^https:/i.test(url) && /^[^/]*[@:]/.test(url)) return fromClone(call, url, git);
  const read = await fromRepository(call, url, requestId);
  const reason = read.ok || read.error.name !== "library_unreachable" ? undefined : read.error.reason;
  if (reason !== "not_found" && reason !== "unsupported") return read;
  return fromClone(call, /^https:/i.test(url) ? url : `https://${url}`, git);
}

/** Installs, or upgrades what is installed already: the one called `--as`, else the only one of that kind. */
export async function installPlugin(action: Extract<CliAction, { kind: "plugin_install" }>, call: CliCaller, git: GitHere): Promise<Done> {
  const { from, requestId, plugin } = action;
  const offered = "url" in from ? await fromAddress(call, from.url, requestId, git) : await fromFolder(call, from.folder);
  if (!offered.ok) return offered;
  const { offers, source } = offered.value;
  const offer = plugin === undefined && offers.length === 1 ? offers[0] : offers.find((one) => one.manifest.id === plugin);
  if (offer === undefined) return refused(`${plugin === undefined ? "name one with --plugin" : `there is no ${plugin}`}: ${offers.map((one) => one.manifest.id).join(", ")}`);
  const listed = await ask(call, "plugin/list", { limit: 200 }, OPS["plugin/list"].result);
  if (!listed.ok) return listed;
  const kind = offer.manifest.id;
  const same = listed.value.items.filter((one) => one.kind === kind);
  const known = action.key === undefined ? (same.find((one) => one.key === kind) ?? (same.length === 1 ? same[0] : undefined)) : same.find((one) => one.key === action.key);
  if (known === undefined && action.key === undefined && same.length > 1) return refused(`name one with --as: ${same.map((one) => one.key).join(", ")}`);
  const params = { request_id: requestId, source: source(offer.path) };
  return known ? call.call("plugin/upgrade", { ...params, plugin: known.id }) : call.call("plugin/install", { ...params, ...(action.key !== undefined && { key: action.key }) });
}
