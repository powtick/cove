import { create } from "zustand";
import type { TextPage, WorkspaceBinary } from "../data/session-file";
import type { Binary, Disk, Entry, Hunk, Language, write } from "../shared";

type WriteFailure = Extract<ReturnType<typeof write>, { error: string }>;
type FileError = Exclude<WriteFailure["error"], "file_changed"> | "host_unreachable" | "saveFailed" | "saveUnknown" | "downloadFailed" | "readFailed";
export type FileOpenProblem = "detail.fileNotFound" | "detail.fileAmbiguous" | "detail.fileDenied" | "detail.fileUnavailable";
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
  readonly root: string;
  readonly platform?: string | undefined;
  expanded: string[];
  only: boolean;
  cursor: string | null;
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

export function newPanel(root: string, remote: boolean, platform?: string): Panel {
  return {
    open: true,
    root,
    ...(platform === undefined ? {} : { platform }),
    expanded: [],
    only: false,
    cursor: null,
    file: null,
    enlarged: false,
    ...(remote ? { remote: { folders: {}, denied: [] } } : {}),
  };
}
