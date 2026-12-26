// Reading a public repository without git (docs/architecture/plugins.md §3): the default branch's commit from the
// address every git server answers, then that commit's archive.

import { PLUGIN_FETCH_TIMEOUT_MS, PLUGIN_PACKAGE_MAX_BYTES } from "../../../shared/constants.js";
import type { ReleaseHttp } from "../../updates/source.js";

export type RepositoryHttp = ReleaseHttp;

/** Why a repository could not be read, as a word clients translate. */
export type RepositoryFailure = "bad_address" | "not_found" | "unsupported" | "too_large" | "network";
export type RepositoryReply<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: RepositoryFailure };

const REFS_MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

function failure(reason: RepositoryFailure): { readonly ok: false; readonly reason: RepositoryFailure } {
  return { ok: false, reason };
}

/** The address as it is kept: `https`, no `.git`, no trailing slash. */
export function repositoryUrl(input: string): string | undefined {
  const text = input.trim();
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  return path.split("/").filter((part) => part !== "").length < 2 ? undefined : `https://${url.host}${path}`;
}

/** The archive addresses to try: GitHub's and Forgejo's, then GitLab's. */
export function archiveUrls(repository: string, commit: string): readonly string[] {
  const name = repository.split("/").at(-1) ?? "";
  return [`${repository}/archive/${commit}.tar.gz`, `${repository}/-/archive/${commit}/${name}-${commit}.tar.gz`];
}

async function read(response: Response, limit: number): Promise<RepositoryReply<Uint8Array>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) return failure("too_large");
    chunks.push(chunk);
  }
  return { ok: true, value: Buffer.concat(chunks, size) };
}

async function get(http: RepositoryHttp, address: string, limit: number): Promise<RepositoryReply<Uint8Array>> {
  let url = new URL(address);
  const signal = AbortSignal.timeout(PLUGIN_FETCH_TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await http(url.href, { signal, headers: { "User-Agent": "cove-hub" }, redirect: "manual" });
      if (response.status === 200) return await read(response, limit);
      await response.body?.cancel();
      const location = response.headers.get("Location");
      if (response.status < 300 || response.status >= 400 || location === null) return failure(response.status >= 500 ? "network" : "not_found");
      url = new URL(location, url);
      if (url.protocol !== "https:") return failure("network");
    }
    return failure("network");
  } catch {
    return failure("network");
  }
}

/** The commit `HEAD` names in a git server's ref advertisement: length-prefixed lines, the first ref being `HEAD`. */
export function headCommit(refs: string): string | undefined {
  const line = refs.split("\n").find((entry) => / HEAD(?:\0|$)/.test(entry));
  const commit = line?.split(" HEAD")[0]?.replace(/^(?:0000)?[0-9a-f]{4}/, "");
  return commit !== undefined && COMMIT.test(commit) ? commit : undefined;
}

export async function latestCommit(http: RepositoryHttp, repository: string): Promise<RepositoryReply<string>> {
  const refs = await get(http, `${repository}.git/info/refs?service=git-upload-pack`, REFS_MAX_BYTES);
  if (!refs.ok) return refs;
  const commit = headCommit(new TextDecoder().decode(refs.value));
  return commit === undefined ? failure("unsupported") : { ok: true, value: commit };
}

export async function downloadCommit(http: RepositoryHttp, repository: string, commit: string): Promise<RepositoryReply<Uint8Array>> {
  let last = failure("unsupported");
  for (const url of archiveUrls(repository, commit)) {
    const got = await get(http, url, PLUGIN_PACKAGE_MAX_BYTES);
    // Some sites answer a page instead of the archive.
    if (got.ok && got.value[0] === 0x1f && got.value[1] === 0x8b) return got;
    if (!got.ok && got.reason !== "not_found") last = got;
    if (last.reason === "too_large") break;
  }
  return last;
}
