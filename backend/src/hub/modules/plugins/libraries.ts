// Plugin libraries: public repositories read into the hub (docs/architecture/plugins.md §3).
import type { PluginOffer } from "../../../ops/index.js";
import { type Archive, openArchive } from "../../../platform/archive.js";
import type { SqlDatabase } from "../../../platform/db.js";
import type { Clock } from "../../../shared/clock.js";
import { PAGE_MAX_LIMIT } from "../../../shared/constants.js";
import { deleteLibrary, getLibrary, type LibraryRow, libraryByUrl, listLibraries, saveLibrary } from "../../db/repos/plugins.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import type { PluginFiles } from "./files.js";
import { inspectPackage, type PackageContent } from "./package.js";
import { downloadCommit, latestCommit, type RepositoryHttp, repositoryUrl } from "./repository.js";

export interface LibrariesDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly files: PluginFiles;
  readonly hubVersion: string;
  readonly http: RepositoryHttp;
}

/** One plugin of a package, ready to be put into its folder. */
export interface Unpacked {
  readonly archive: Archive;
  readonly root: string;
  readonly offer: PluginOffer;
}

export async function openPackage(bytes: Uint8Array, hubVersion: string): Promise<Outcome<{ readonly archive: Archive; readonly content: PackageContent }>> {
  const archive = await openArchive(bytes);
  if (archive === undefined) return refuse("plugin_invalid", { field: "package", reason: "it is not a .tar.gz archive" });
  const content = await inspectPackage(archive, hubVersion);
  return content.ok ? ok({ archive, content: content.value }) : content;
}

export function pick({ archive, content }: { readonly archive: Archive; readonly content: PackageContent }, path: string): Outcome<Unpacked> {
  const offer = content.offers.find((one) => one.path === path);
  return offer === undefined ? refuse("not_found") : ok({ archive, root: content.root, offer });
}

export class Libraries {
  readonly #deps: LibrariesDeps;

  constructor(deps: LibrariesDeps) {
    this.#deps = deps;
  }

  async add(address: string): Promise<Outcome<LibraryRow>> {
    const url = repositoryUrl(address);
    if (url === undefined) return refuse("library_unreachable", { reason: "bad_address" });
    return this.#read(url, await libraryByUrl(this.#deps.db, url));
  }

  async refresh(id: string): Promise<Outcome<LibraryRow>> {
    const row = await getLibrary(this.#deps.db, id);
    return row === undefined ? refuse("not_found") : this.#read(row.url, row);
  }

  async remove(id: string): Promise<boolean> {
    const removed = await deleteLibrary(this.#deps.db, id);
    if (removed) await this.#deps.files.removeArchive(id);
    return removed;
  }

  /** The ids of all libraries: few, but read in pages like every list. */
  async ids(): Promise<string[]> {
    const ids: string[] = [];
    for (;;) {
      const rows = await listLibraries(this.#deps.db, ids.at(-1), PAGE_MAX_LIMIT);
      ids.push(...rows.map((row) => row.id));
      if (rows.length < PAGE_MAX_LIMIT) return ids;
    }
  }

  async unpack(id: string, path: string): Promise<Outcome<Unpacked>> {
    const { db, files, http, hubVersion } = this.#deps;
    const row = await getLibrary(db, id);
    if (row === undefined) return refuse("not_found");
    let bytes = await files.archive(id);
    if (bytes === undefined) {
      const got = await downloadCommit(http, row.url, row.commit);
      if (!got.ok) return refuse("library_unreachable", { reason: got.reason });
      bytes = got.value;
      await files.saveArchive(id, bytes);
    }
    const opened = await openPackage(bytes, hubVersion);
    if (!opened.ok) return opened;
    await files.saveIcons(opened.value.content.icons);
    return pick(opened.value, path);
  }

  async #read(url: string, known: LibraryRow | undefined): Promise<Outcome<LibraryRow>> {
    const { db, clock, files, http, hubVersion } = this.#deps;
    const commit = await latestCommit(http, url);
    if (!commit.ok) return refuse("library_unreachable", { reason: commit.reason });
    // Presentation rules can change independently of the repository commit.
    const cached = known?.commit === commit.value ? await files.archive(known.id) : undefined;
    let bytes = cached;
    if (!bytes) {
      const got = await downloadCommit(http, url, commit.value);
      if (!got.ok) return refuse("library_unreachable", { reason: got.reason });
      bytes = got.value;
    }
    const opened = await openPackage(bytes, hubVersion);
    if (!opened.ok) return opened;
    const { content } = opened.value;
    await files.saveIcons(content.icons);
    const row = await saveLibrary(db, { id: known?.id ?? this.#deps.newId(), url, commit: commit.value, ...content }, clock.now());
    if (!cached) await files.saveArchive(row.id, bytes);
    return ok(row);
  }
}
