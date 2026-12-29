import { create } from "zustand";
import type { TextPage, WorkspaceBinary } from "../data/session-file";
import { type Binary, type Disk, type Entry, type Hunk, type Language, parentOf, relative, samePathFor, within, type write } from "../shared";

type WriteFailure = Extract<ReturnType<typeof write>, { error: string }>;
type FileError = Exclude<WriteFailure["error"], "file_changed"> | "host_unreachable" | "saveFailed" | "saveUnknown" | "downloadFailed" | "readFailed";
type FolderProblem = "detail.folderNotFound" | "detail.folderDenied" | "detail.folderUnavailable";
export type FileOpenProblem = "detail.fileNotFound" | "detail.fileAmbiguous" | "detail.fileDenied" | "detail.fileUnavailable" | FolderProblem;
export type FileProblem = `errors.${FileError}` | FileOpenProblem | "files.trashFailed" | "files.recycleFailed" | "files.watchFailed" | "files.gitFailed" | "files.openFailed";

/** Maps a file read or open error name to the sentence shown in the panel or beside a link. */
export function openProblem(code: string | undefined): FileOpenProblem {
  switch (code) {
    case "not_found":
      return "detail.fileNotFound";
    case "path_denied":
      return "detail.fileDenied";
    default:
      return "detail.fileUnavailable";
  }
}

/** The same for a folder a link names. */
export function folderProblem(code: string | undefined): FolderProblem {
  switch (code) {
    case "not_found":
      return "detail.folderNotFound";
    case "path_denied":
      return "detail.folderDenied";
    default:
      return "detail.folderUnavailable";
  }
}

/** The file open in a session's panel. */
export interface Opened {
  path: string;
  /** What the editor holds now. */
  text: string[];
  /** The text as read or last saved: unsaved while `text` differs. */
  saved: string[];
  /** The version it was read or saved at. */
  version: string;
  /** HEAD's lines for the marks beside the line numbers; null when git has none. */
  head: string[] | null;
  editable: boolean;
  binary?: Binary & WorkspaceBinary;
  hunks?: Hunk[];
  /** Stays true after the final page is read or a later read fails. */
  paged?: boolean;
  limit?: number;
  more?: TextPage["next"];
  crlf?: boolean;
  saving?: boolean;
  unknown?: { requestId: string; path: string; text: string[] } | null;
  /** A save refused with `file_changed`: the version on disk now (the bar with three ways out shows); else null. */
  conflict: string | null;
  saveError?: FileProblem | null;
  /** The hunk open under its lines (its index in the file's hunks). */
  diff: number | null;
  /** Opened from a link to a line (`src/retry.ts:12`): the editor starts there. */
  at?: number;
  /** Opened from a link to a heading (`guide.md#install`): the Markdown preview starts there. */
  anchor?: string | undefined;
  /** A file with a rendered view shows it or its source (files.md §7); absent: the view, or the source when opened at a line. */
  mode?: "preview" | "source";
  /** The language chosen in the menu; absent: the one its name and first line say. */
  language?: Language | null;
}

export interface RemoteTree {
  home?: string;
  folders: Record<string, Entry[]>;
  denied: string[];
  marks?: Record<string, NonNullable<Entry["git"]>> | null;
}

export interface Panel {
  remote?: RemoteTree;
  reading?: number | null;
  error?: FileProblem | null;
  open: boolean;
  /** The session folder. */
  readonly root: string;
  readonly platform?: string | undefined;
  /** The folder outside the session folder that a link opened, whose tree is the first level now; null: the session folder's. */
  folder: string | null;
  expanded: string[];
  only: boolean;
  cursor: string | null;
  /** The folder a link just opened: the tree brings its row into view once it is drawn, then forgets it. */
  reveal: string | null;
  file: Opened | null;
  /** Over the whole window instead of beside the conversation (files.md §1), until restored or closed. */
  enlarged: boolean;
}

interface Files {
  disks: Record<string, Disk>;
  panels: Record<string, Panel>;
}

export const useFiles = create<Files>()(() => ({ disks: {}, panels: {} }));

export const isDirty = (f: Opened | null | undefined) => !!f && f.text !== f.saved && f.text.join("\n") !== f.saved.join("\n");

/** A lost receipt must be checked even when undo has restored the last known contents. */
export const canCheckOrSave = (file: Opened | null | undefined) => !!file && !file.saving && (!!file.unknown || (file.conflict === null && isDirty(file)));

export function setPanel(id: string, change: Partial<Panel> | ((p: Panel) => Partial<Panel>)) {
  useFiles.setState((s) => {
    const p = s.panels[id];
    if (!p) return s;
    return { panels: { ...s.panels, [id]: { ...p, ...(typeof change === "function" ? change(p) : change) } } };
  });
}

export function setFile(id: string, change: Partial<Opened>) {
  setPanel(id, (p) => (p.file ? { file: { ...p.file, ...change } } : {}));
}

export const panelOf = (id: string): Panel | undefined => useFiles.getState().panels[id];

export function setTree(id: string, change: Partial<RemoteTree>) {
  const remote = panelOf(id)?.remote;
  if (remote) setPanel(id, { remote: { ...remote, ...change } });
}

/** The choices of what the panels show, a link's while it is looked up too: a late answer to an older one changes nothing. */
export class Choices {
  /** By session: a choice made in one leaves another's alone. */
  readonly #latest = new Map<string, number>();

  /** The newest choice. It holds until the next one, or until the file open now changes. */
  make(id: string, platform: string | undefined) {
    const request = (this.#latest.get(id) ?? 0) + 1;
    this.#latest.set(id, request);
    const prev = panelOf(id)?.file;
    if (panelOf(id)?.reading != null) setPanel(id, { reading: null });
    const latest = () => request === this.#latest.get(id);
    const current = () => {
      const f = panelOf(id)?.file;
      const sameFile = prev?.path === undefined || f?.path === undefined ? prev?.path === f?.path : samePathFor(platform, prev.path, f.path);
      return latest() && sameFile && prev?.text === f?.text && prev?.version === f?.version && !f?.saving;
    };
    return { prev, latest, current };
  }
}

export function newPanel(root: string, remote: boolean, platform?: string): Panel {
  return {
    open: true,
    root,
    ...(platform === undefined ? {} : { platform }),
    folder: null,
    expanded: [],
    only: false,
    cursor: null,
    reveal: null,
    file: null,
    enlarged: false,
    ...(remote ? { remote: { folders: {}, denied: [] } } : {}),
  };
}

/** The folder whose tree is the panel's first level. */
export const treeRoot = (p: Panel) => p.folder ?? p.root;

/** The folders of the tree on the first level that are read and watched: its top and the open ones. */
export const treeFolders = (p: Panel) => [treeRoot(p), ...p.expanded.filter((dir) => within(dir, treeRoot(p), p.platform))];

/**
 * The panel showing the folder a link names (files.md §2): in the session folder's tree, opened down to it with the
 * cursor on it; outside the session folder (or in its `.git`, which that tree leaves out) a tree of its own.
 */
export function folderTree(p: Panel, path: string): Partial<Panel> {
  const inside = within(path, p.root, p.platform) && !relative(path, p.root, p.platform).split(/[\\/]/).includes(".git");
  if (!inside) return { file: null, error: null, folder: path, cursor: null, reveal: null };
  const down: string[] = [];
  for (let dir: string | null = path; dir && !samePathFor(p.platform, dir, p.root); dir = parentOf(dir, p.platform)) down.unshift(dir);
  const row = down.at(-1) ?? null;
  const closed = down.filter((dir) => !p.expanded.some((d) => samePathFor(p.platform, d, dir)));
  return { file: null, error: null, folder: null, only: false, cursor: row, reveal: row, expanded: [...p.expanded, ...closed] };
}

/** The first level behind a file a link names: a linked folder's tree only while the file is in it and not the session's. */
export const treeBehind = (p: Panel, path: string) => (p.folder && within(path, p.folder, p.platform) && !within(path, p.root, p.platform) ? p.folder : null);
