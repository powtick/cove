// At most one file panel is visible. Its watches belong to one connection, its draft to
// the session. A hidden panel keeps the draft but has no watches and takes no late reads.
import type { HubBridge } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import type { HubDataRuntime } from "../data/hub";
import { CoveError } from "../data/link";
import type { IdGenerator } from "../data/session-actions";
import { locationOf, type SessionFiles, sessionFiles } from "../data/session-file";
import { unscoped } from "../data/view";
import { copyName, type Entry, isFolderLink, isHomeRelativeFor, isWindowsPlatform, linkedFile, mayBeFolder, parentOf, samePathFor, suffixPath, within } from "../shared";
import { readFailure, saveFailure } from "./failures";
import { type LinkedFile, type LinkedFolder, linkedFolder, type Otherwise, readLinked } from "./link-lookup";
import {
  Choices,
  type FileOpenProblem,
  type FileProblem,
  folderProblem,
  folderTree,
  isDirty,
  newPanel,
  type Opened,
  openProblem,
  type Panel,
  panelOf,
  setFile,
  setPanel,
  setTree,
  treeBehind,
  treeFolders,
  treeRoot,
  useFiles,
} from "./panels";

interface Watch {
  id?: string;
  read?: object;
}

/** Where a link leads on the session's device. */
interface LinkTarget extends Otherwise {
  path: string;
  line: number;
  anchor?: string;
  folder?: boolean;
}

/** How a file is opened: at a line or a heading, and, for a link, where else it may be. */
export interface Opening extends Pick<Otherwise, "suffix"> {
  at?: number | undefined;
  anchor?: string | undefined;
  /** The file, read already to find out whether the link names one. */
  found?: LinkedFile | undefined;
  /** Opened by a link, not from the tree: ‹ goes back to the tree the file belongs to. */
  linked?: boolean;
}

// A directory watch identifies the listing, even if the same path is opened again.
type ErrorSource = Watch | "git_status" | "git_diff";

export class RemotePanels {
  readonly #runtime: HubDataRuntime;
  readonly #ids: IdGenerator;
  readonly #download: HubBridge["downloadFile"] | undefined;
  readonly #choices = new Choices();
  /** The open panels of the sessions on screen, each read and watched over its session's link. */
  readonly #active = new Map<string, ActivePanel>();
  #visible: readonly string[] = [];
  /** The folder being shown right now, listed a moment ago. */
  #listed: Entry[] | undefined;

  constructor(runtime: HubDataRuntime, ids: IdGenerator, download?: HubBridge["downloadFile"]) {
    this.#runtime = runtime;
    this.#ids = ids;
    this.#download = download;
    runtime.onDropped((hub) => {
      useFiles.setState(({ panels }) => ({ panels: Object.fromEntries(Object.entries(panels).filter(([id]) => unscoped(id)?.hub !== hub)) }));
    });
    runtime.onFilesChanged((hub, watch) => {
      for (const active of this.#active.values()) if (active.ops.hub === hub) active.changed(watch);
    });
    runtime.store.subscribe((next, prev) => {
      for (const id of this.#visible) {
        if (!panelOf(id)?.open) continue;
        const active = this.#active.get(id);
        const hub = active?.ops.hub ?? unscoped(id)?.hub;
        if (!hub || next.domains[hub] === prev.domains[hub]) continue;
        if (locationOf(runtime, id)?.connection !== active?.ops.connection) this.#refresh(id);
      }
    });
    useFiles.subscribe((s, prev) => {
      for (const id of this.#visible) {
        const p = s.panels[id];
        const old = prev.panels[id];
        const sameOpt = (a: string | undefined, b: string | undefined) => (a === undefined || b === undefined ? a === b : samePathFor(p?.platform ?? old?.platform, a, b));
        if (p?.open !== old?.open || !sameOpt(p?.root, old?.root) || p?.folder !== old?.folder || p?.expanded !== old?.expanded || !sameOpt(p?.file?.path, old?.file?.path)) this.#refresh(id);
      }
    });
  }

  /** The sessions on screen whose device can be reached. */
  show(ids: readonly string[]) {
    const was = this.#visible;
    if (was.length === ids.length && was.every((id, i) => id === ids[i])) return;
    this.#visible = ids;
    for (const id of new Set([...was, ...ids])) if (was.includes(id) !== ids.includes(id)) this.#refresh(id);
  }

  #refresh(id: string) {
    const panel = panelOf(id);
    const on = this.#visible.includes(id) && panel?.open && locationOf(this.#runtime, id)?.connection !== undefined;
    let active = this.#active.get(id);
    if (active && (!on || !active.ops.current())) {
      active.close();
      this.#active.delete(id);
      active = undefined;
    }
    if (!on || !panel) return;
    if (!active) {
      active = new ActivePanel(id, sessionFiles(this.#runtime, id, this.#ids, this.#download), this.#choices);
      this.#active.set(id, active);
      active.start(panel);
    }
    active.sync(panel, this.#listed);
  }

  panel(id: string) {
    return this.#active.get(id);
  }

  /**
   * Resolves a link in a live session (relative to `base` or the session root, or `~/`/`~\` via the node's home).
   * `prose`: written in a reply or a document, so it may name a folder, or a file by its ending; a tool row's path is
   * only ever the file it says.
   */
  async resolveLink(id: string, link: string, base?: string, prose = true): Promise<LinkTarget | FileOpenProblem> {
    const loc = locationOf(this.#runtime, id);
    const problem = prose && isFolderLink(link, loc?.platform) ? folderProblem : openProblem;
    if (!loc?.connection) return problem(undefined);
    let home: string | undefined;
    if (isHomeRelativeFor(loc.platform, link)) {
      try {
        home = panelOf(id)?.remote?.home ?? (await sessionFiles(this.#runtime, id, this.#ids, this.#download).home());
      } catch (error) {
        return problem(error instanceof CoveError ? error.name : undefined);
      }
    }
    const target = linkedFile(link, loc.root, home, base, loc.platform);
    if (!target?.path) return problem(undefined);
    if (!prose) return { ...target, folder: false };
    if (target.folder) return target;
    const suffix = suffixPath(link, base, loc.platform);
    return { ...target, ...(suffix ? { suffix } : {}), ...(mayBeFolder(target.path, loc.platform) ? { orFolder: true } : {}) };
  }

  /**
   * What a link that may name a folder leads to, looked up before the panel changes: the folder, listed; the file, read,
   * when its path may be either; or why none opens. Null once something else was chosen.
   */
  async find(id: string, { path, folder, ...otherwise }: LinkTarget): Promise<LinkedFile | LinkedFolder | FileOpenProblem | null> {
    const nameOf = (error: unknown) => (error instanceof CoveError ? error.name : undefined);
    const { current } = this.#choices.make(id, locationOf(this.#runtime, id)?.platform);
    const here = () => this.#visible.includes(id) && current();
    try {
      const ops = sessionFiles(this.#runtime, id, this.#ids, this.#download);
      const outcome = folder ? await linkedFolder(ops, path) : await readLinked(ops, path, otherwise, here, here);
      if (!outcome || !here()) return null;
      if (outcome.kind === "problem") return outcome.problem;
      return outcome.kind === "error" ? openProblem(nameOf(outcome.error)) : outcome;
    } catch (error) {
      if (!here()) return null;
      return folder ? folderProblem(nameOf(error)) : openProblem(nameOf(error));
    }
  }

  /** Shows a folder a link names, just listed; a closed panel opens on it. */
  showFolder(id: string, { path, entries }: LinkedFolder) {
    const loc = locationOf(this.#runtime, id);
    if (!loc) return;
    const p = panelOf(id) ?? newPanel(loc.root, true, loc.platform);
    const remote = { denied: [], ...p.remote, folders: { ...p.remote?.folders, [path]: entries } };
    this.#listed = entries;
    useFiles.setState(({ panels }) => ({ panels: { ...panels, [id]: { ...p, ...folderTree(p, path), open: true, remote } } }));
    this.#listed = undefined;
  }
}

class ActivePanel {
  readonly id: string;
  readonly ops: SessionFiles;
  readonly #choices: Choices;
  readonly #watches = new Map<string, Watch>();
  #closed = false;
  #errorSource: ErrorSource | undefined;
  #checking = false;
  #changedAgain = false;
  #next: Opened["more"];
  #diff = 0;

  constructor(id: string, ops: SessionFiles, choices: Choices) {
    this.id = id;
    this.ops = ops;
    this.#choices = choices;
  }

  start(p: Panel) {
    setPanel(this.id, { error: null });
    runDetached(
      "files.home",
      this.ops.home().then((home) => {
        if (!this.#closed) setTree(this.id, { home });
      }),
      () => this.#problem("detail.fileUnavailable"),
    );
    this.#git();
    if (p.file && !p.file.unknown && !isDirty(p.file)) this.reload();
  }

  #problem(error: FileProblem, source?: ErrorSource) {
    if (this.#closed) return;
    this.#errorSource = source;
    setPanel(this.id, { error });
  }

  // A successful directory read must not dismiss an unrelated failure.
  #recovered(source: ErrorSource) {
    if (this.#closed || this.#errorSource !== source) return;
    this.#errorSource = undefined;
    if (panelOf(this.id)?.error) setPanel(this.id, { error: null });
  }

  /** Reads and watches what the panel shows. `listed`: a folder's entries that were read just now. */
  sync(p: Panel, listed?: Entry[]) {
    const desired = new Set(treeFolders(p));
    if (p.file) desired.add(p.file.path);
    else this.#recovered("git_diff");
    for (const [path, watch] of this.#watches) {
      if (desired.has(path)) continue;
      this.#watches.delete(path);
      this.#recovered(watch);
      if (watch.id) runDetached("files.unwatch", this.ops.unwatch(watch.id));
    }
    for (const path of desired) {
      if (this.#watches.has(path)) continue;
      const token: Watch = {};
      this.#watches.set(path, token);
      runDetached(
        "files.watch",
        this.ops.watch(path).then(({ watch }) => {
          if (this.#watches.get(path) === token) token.id = watch;
          else return this.ops.unwatch(watch);
        }),
        (_, error) => {
          if (this.#watches.get(path) === token && !(error instanceof CoveError && error.name === "path_denied")) this.#problem("files.watchFailed");
        },
      );
      const isFile = !!p.file && samePathFor(this.ops.platform, path, p.file.path);
      if (!isFile && !(listed && p.remote?.folders[path] === listed)) this.#list(path);
    }
  }

  close() {
    this.#closed = true;
    this.#clearProgress();
    for (const watch of this.#watches.values()) if (watch.id) runDetached("files.unwatch", this.ops.unwatch(watch.id));
    this.#watches.clear();
  }

  changed(watch: string) {
    for (const [path, token] of this.#watches) {
      if (token.id !== watch) continue;
      const file = panelOf(this.id)?.file;
      if (!file || !samePathFor(this.ops.platform, file.path, path)) this.#list(path);
      else if (!isDirty(file) && !file.saving && !file.unknown) this.reload();
      this.#git();
      return;
    }
  }

  // A single write can notify both a directory and its file. Keep at most one
  // status request running, and read once more if a change came in during it.
  #git() {
    if (this.#checking) {
      this.#changedAgain = true;
      return;
    }
    this.#checking = true;
    runDetached(
      "files.git_status",
      this.ops
        .status()
        .then(
          (marks) => {
            if (this.#closed || this.#changedAgain) return;
            this.#recovered("git_status");
            setTree(this.id, { marks });
          },
          () => {
            if (!this.#changedAgain) this.#problem("files.gitFailed", "git_status");
          },
        )
        .finally(() => {
          this.#checking = false;
          if (this.#changedAgain && !this.#closed) {
            this.#changedAgain = false;
            this.#git();
          }
        }),
    );
  }

  #list(path: string) {
    const token = this.#watches.get(path);
    if (!token) return;
    const request = {};
    token.read = request;
    const current = () => this.#watches.get(path) === token && request === token.read;
    runDetached(
      "files.list",
      this.ops.list(path).then((entries) => {
        const remote = panelOf(this.id)?.remote;
        if (!current() || !remote) return;
        this.#recovered(token);
        setTree(this.id, { folders: { ...remote.folders, [path]: entries } });
      }),
      (_, error) => {
        if (!current()) return;
        const p = panelOf(this.id);
        if (p?.remote && !samePathFor(this.ops.platform, path, treeRoot(p)) && error instanceof CoveError && error.name === "path_denied") {
          setTree(this.id, { denied: [...p.remote.denied, path] });
          setPanel(this.id, { expanded: p.expanded.filter((d) => !within(d, path, this.ops.platform)) });
        } else this.#problem(p?.folder ? folderProblem(error instanceof CoveError ? error.name : undefined) : readFailure(error), token);
      },
    );
  }

  #compare(file: Opened) {
    const request = ++this.#diff;
    if (file.binary || file.paged) return;
    const current = () => {
      const f = panelOf(this.id)?.file;
      return !this.#closed && request === this.#diff && !!f && samePathFor(this.ops.platform, f.path, file.path) && f.version === file.version;
    };
    runDetached(
      "files.git_diff",
      this.ops.diff(file.path, file).then((hunks) => {
        if (!current()) return;
        this.#recovered("git_diff");
        setFile(this.id, { hunks });
      }),
      () => {
        if (current()) this.#problem("files.gitFailed", "git_diff");
      },
    );
  }

  #clearProgress() {
    if (panelOf(this.id)?.reading != null) setPanel(this.id, { reading: null });
  }

  /** Why a file could not be opened, under the bar that is showing. */
  #unopened(problem: FileProblem) {
    if (panelOf(this.id)?.file) setFile(this.id, { saveError: problem });
    else this.#problem(problem);
  }

  async open(path: string, { at, anchor, linked, suffix, found }: Opening = {}) {
    const { prev, ...choice } = this.#choices.make(this.id, this.ops.platform);
    const current = () => !this.#closed && choice.current();
    const progress = (percent: number) => {
      if (!current()) return false;
      setPanel(this.id, { reading: percent });
      return true;
    };
    const outcome = found ?? (await readLinked(this.ops, path, { suffix }, current, progress));
    if (!this.#closed && choice.latest()) this.#clearProgress();
    if (!outcome || outcome.kind === "folder" || !current()) return;
    if (outcome.kind === "problem") return this.#unopened(outcome.problem);
    if (outcome.kind === "error") return this.#unopened(readFailure(outcome.error, !!prev && samePathFor(this.ops.platform, prev.path, outcome.path)));
    const { path: target, result } = outcome;
    const raw = result.page?.text ?? "";
    const text = raw.split(/\r?\n/);
    const file: Opened = {
      path: target,
      text,
      saved: text,
      version: result.version,
      editable: result.editable,
      head: null,
      conflict: null,
      diff: null,
      crlf: raw.includes("\r\n"),
      more: result.page?.next,
      ...(result.page ? { paged: result.paged, limit: result.limit } : {}),
      ...(result.binary ? { binary: result.binary } : {}),
      ...(at ? { at } : {}),
      ...(anchor ? { anchor } : {}),
      // Reading the same file again keeps how it is looked at.
      ...(prev && samePathFor(this.ops.platform, prev.path, target) && prev.mode ? { mode: prev.mode } : {}),
      ...(prev && samePathFor(this.ops.platform, prev.path, target) && prev.language !== undefined ? { language: prev.language } : {}),
    };
    setPanel(this.id, (p) => ({ file, cursor: target, error: null, ...(linked ? { folder: treeBehind(p, target) } : {}) }));
    this.#compare(file);
  }

  reload() {
    const file = panelOf(this.id)?.file;
    if (file && !file.saving) runDetached("files.reload", this.open(file.path));
  }

  more() {
    const file = panelOf(this.id)?.file;
    if (!file?.more || file.more === this.#next) return;
    const next = file.more;
    this.#next = next;
    runDetached(
      "files.read",
      next().then((page) => {
        if (this.#closed || panelOf(this.id)?.file?.text !== file.text) return;
        this.#next = undefined;
        const text = [...file.text.slice(0, -1), ...((file.text.at(-1) ?? "") + page.text).split(/\r?\n/)];
        setFile(this.id, { text, saved: text, more: page.next });
      }),
      () => {
        if (!this.#closed && panelOf(this.id)?.file?.text === file.text) setFile(this.id, { saveError: "errors.readFailed", more: undefined });
      },
    );
  }

  async trash(path: string) {
    const p = panelOf(this.id);
    const platform = this.ops.platform;
    if (!p?.remote?.home || !within(path, p.remote.home, platform) || p.remote.denied.some((d) => samePathFor(platform, d, path))) return;
    try {
      await this.ops.trash(path);
      if (this.#closed) return;
      const now = panelOf(this.id);
      if (!now) return;
      setPanel(this.id, { expanded: now.expanded.filter((d) => !within(d, path, platform)), error: null });
      this.#list(parentOf(path, platform) ?? this.ops.root);
      this.#git();
    } catch {
      this.#problem(isWindowsPlatform(platform) ? "files.recycleFailed" : "files.trashFailed");
    }
  }

  async #write(file: Opened, text: string, base: string | null, copyWord?: string) {
    for (let n = 1; ; n++) {
      const path = copyWord ? copyName(file.path, copyWord, n, this.ops.platform) : file.path;
      try {
        return { path, ...(await this.ops.write(path, text, base, file.limit)) };
      } catch (error) {
        if (!copyWord || !(error instanceof CoveError) || error.name !== "file_exists" || this.#closed) throw error;
      }
    }
  }

  async save(f: Opened, base: string | null, copyWord?: string) {
    if (f.saving || !f.editable) return false;
    const id = this.id;
    const raw = f.text.join(f.crlf ? "\r\n" : "\n");
    const current = () => {
      const now = panelOf(id)?.file;
      return now && samePathFor(this.ops.platform, now.path, f.path) && now.version === f.version && now.saving ? now : null;
    };
    setFile(id, { saving: true, saveError: null });
    try {
      const { path, version } = f.unknown ? await this.ops.checkWrite(f.unknown) : await this.#write(f, raw, base, copyWord);
      const now = current();
      if (!now) return false;
      const file: Opened = { ...now, path, version, saved: f.unknown?.text ?? f.text, saving: false, unknown: null, conflict: null, diff: null, hunks: [] };
      setPanel(id, { file, cursor: path });
      if (!this.#closed) {
        this.#list(parentOf(path, this.ops.platform) ?? this.ops.root);
        this.#git();
        this.#compare(file);
      }
      return !this.#closed && !isDirty(file);
    } catch (error) {
      if (!current()) return false;
      setFile(id, saveFailure(error, f));
      return false;
    }
  }
}
