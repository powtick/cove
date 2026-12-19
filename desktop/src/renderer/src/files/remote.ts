// At most one file panel is visible. Its watches belong to one connection, its draft to
// the session. A hidden panel keeps the draft but has no watches and takes no late reads.
import type { HubBridge } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import type { HubDataRuntime } from "../data/hub";
import { CoveError } from "../data/link";
import type { IdGenerator } from "../data/session-actions";
import { locationOf, type SessionFiles, sessionFiles, UnconfirmedWrite } from "../data/session-file";
import { unscoped } from "../data/view";
import { copyName, isHomeRelativeFor, isWindowsPlatform, linkedFile, parentOf, samePathFor, suffixPath, within } from "../shared";
import { readWithSuffix } from "./link-lookup";
import { type FileOpenProblem, type FileProblem, isDirty, type Opened, openProblem, type Panel, panelOf, setFile, setPanel, setTree, useFiles } from "./panels";

interface Watch {
  id?: string;
  read?: object;
}

// A directory watch identifies the listing, even if the same path is opened again.
type ErrorSource = Watch | "git_status" | "git_diff";

export class RemotePanels {
  readonly #runtime: HubDataRuntime;
  readonly #ids: IdGenerator;
  readonly #download: HubBridge["downloadFile"] | undefined;
  #active: ActivePanel | undefined;
  #visible: string | null = null;

  constructor(runtime: HubDataRuntime, ids: IdGenerator, download?: HubBridge["downloadFile"]) {
    this.#runtime = runtime;
    this.#ids = ids;
    this.#download = download;
    runtime.onDropped((hub) => {
      useFiles.setState(({ panels }) => ({ panels: Object.fromEntries(Object.entries(panels).filter(([id]) => unscoped(id)?.hub !== hub)) }));
    });
    runtime.onFilesChanged((hub, watch) => {
      if (this.#active?.ops.hub === hub) this.#active.changed(watch);
    });
    runtime.store.subscribe((next, prev) => {
      const id = this.#visible;
      if (!id || !panelOf(id)?.open) return;
      const hub = this.#active?.ops.hub ?? unscoped(id)?.hub;
      if (!hub || next.domains[hub] === prev.domains[hub]) return;
      if (locationOf(runtime, id)?.connection !== this.#active?.ops.connection) this.#refresh();
    });
    useFiles.subscribe((s, prev) => {
      const id = this.#visible;
      if (!id) return;
      const p = s.panels[id];
      const old = prev.panels[id];
      const sameOpt = (a: string | undefined, b: string | undefined) => (a === undefined || b === undefined ? a === b : samePathFor(p?.platform ?? old?.platform, a, b));
      if (p?.open !== old?.open || !sameOpt(p?.root, old?.root) || p?.expanded !== old?.expanded || !sameOpt(p?.file?.path, old?.file?.path)) this.#refresh();
    });
  }

  show(id: string | null) {
    if (this.#visible === id) return;
    this.#visible = id;
    this.#refresh();
  }

  #refresh() {
    const id = this.#visible;
    const panel = id ? panelOf(id) : undefined;
    const on = id && panel?.open && locationOf(this.#runtime, id)?.connection !== undefined;
    if (this.#active && (!on || this.#active.id !== id || !this.#active.ops.current())) {
      this.#active.close();
      this.#active = undefined;
    }
    if (!on || !id || !panel) return;
    if (!this.#active) {
      this.#active = new ActivePanel(id, sessionFiles(this.#runtime, id, this.#ids, this.#download));
      this.#active.start(panel);
    }
    this.#active.sync(panel);
  }

  panel(id: string) {
    return this.#active?.id === id ? this.#active : undefined;
  }

  /** Resolves a link in a live session (relative to `base` or the session root, or `~/`/`~\` via the node's home). */
  async resolveLink(id: string, link: string, base?: string, allowSuffix = !base): Promise<{ path: string; line: number; anchor?: string; suffix?: string } | FileOpenProblem> {
    const loc = locationOf(this.#runtime, id);
    if (!loc?.connection) return "detail.fileUnavailable";
    let home: string | undefined;
    if (isHomeRelativeFor(loc.platform, link)) {
      try {
        home = panelOf(id)?.remote?.home ?? (await sessionFiles(this.#runtime, id, this.#ids, this.#download).home());
      } catch (error) {
        return openProblem(error instanceof CoveError ? error.name : undefined);
      }
    }
    const target = linkedFile(link, loc.root, home, base, loc.platform);
    if (!target?.path) return "detail.fileUnavailable";
    const suffix = allowSuffix ? suffixPath(link, base, loc.platform) : null;
    return suffix ? { ...target, suffix } : target;
  }
}

class ActivePanel {
  readonly id: string;
  readonly ops: SessionFiles;
  readonly #watches = new Map<string, Watch>();
  #closed = false;
  #errorSource: ErrorSource | undefined;
  #checking = false;
  #changedAgain = false;
  #next: Opened["more"];
  #read = 0;
  #diff = 0;

  constructor(id: string, ops: SessionFiles) {
    this.id = id;
    this.ops = ops;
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

  sync(p: Panel) {
    const desired = new Set([p.root, ...p.expanded]);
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
      if (!p.file || !samePathFor(this.ops.platform, path, p.file.path)) this.#list(path);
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
        if (p?.remote && !samePathFor(this.ops.platform, path, p.root) && error instanceof CoveError && error.name === "path_denied") {
          setTree(this.id, { denied: [...p.remote.denied, path] });
          setPanel(this.id, { expanded: p.expanded.filter((d) => !within(d, path, this.ops.platform)) });
        } else this.#problem(readFailure(error), token);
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

  async open(path: string, at?: number, anchor?: string, suffix?: string) {
    const prev = panelOf(this.id)?.file;
    const request = ++this.#read;
    const current = () => {
      const f = panelOf(this.id)?.file;
      const sameFile = prev?.path === undefined || f?.path === undefined ? prev?.path === f?.path : samePathFor(this.ops.platform, prev.path, f.path);
      return !this.#closed && request === this.#read && sameFile && prev?.text === f?.text && prev?.version === f?.version && !f?.saving;
    };
    const outcome = await readWithSuffix(this.ops, path, suffix, current, (percent) => {
      if (!current()) return false;
      setPanel(this.id, { reading: percent });
      return true;
    });
    if (!this.#closed && request === this.#read) this.#clearProgress();
    if (!outcome || !current()) return;
    if (outcome.kind !== "ok") {
      const problem = outcome.kind === "problem" ? outcome.problem : readFailure(outcome.error, !!prev && samePathFor(this.ops.platform, prev.path, outcome.path));
      if (prev) setFile(this.id, { saveError: problem });
      else this.#problem(problem);
      return;
    }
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
    setPanel(this.id, { file, cursor: target, error: null });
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

function readFailure(error: unknown, reload = false): FileProblem {
  const problem = openProblem(error instanceof CoveError ? error.name : undefined);
  return reload && problem === "detail.fileUnavailable" ? "errors.readFailed" : problem;
}

function saveFailure(error: unknown, f: Opened): Partial<Opened> {
  if (error instanceof UnconfirmedWrite) {
    const unknown = f.unknown ?? { requestId: error.requestId, path: error.path, text: f.text };
    return { saving: false, unknown, saveError: "errors.saveUnknown" };
  }
  const e = error instanceof CoveError ? error : undefined;
  if (e?.name === "file_changed" && typeof e.data.current_version === "string") {
    return { saving: false, unknown: null, conflict: e.data.current_version };
  }
  return { saving: false, unknown: null, saveError: failure(e?.name) };
}

function failure(code: string | undefined): FileProblem {
  switch (code) {
    case "host_unreachable":
    case "file_too_large":
    case "file_exists":
    case "read_only_path":
    case "path_denied":
      return `errors.${code}`;
    case "not_connected":
      return "errors.host_unreachable";
    case "rate_limited":
    default:
      return "errors.saveFailed";
  }
}
