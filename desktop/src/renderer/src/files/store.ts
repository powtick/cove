import type { HandOff } from "../../../shared/bridge";
import { runDetached } from "../../../shared/detached";
import { live as hubLive } from "../data/live";
import { locationOf, sessionFiles } from "../data/session-file";
import { problemOf } from "../detail/connection";
import { samePlace } from "../panes";
import { bridge } from "../platform/electron";
import {
  copyPath,
  type Disk,
  diskOf,
  exceedsEditLimit,
  FILES,
  FS_EDIT_MAX_BYTES,
  makeT,
  nameOf,
  read,
  relative,
  type Session,
  STRINGS,
  samePathFor,
  search,
  sessionDirectory,
  trash,
  within,
  write,
} from "../shared";
import { recordAction, useStore } from "../store";
import { useConfirm } from "../ui/Confirm";
import { fileTarget, panelKey, panelOwner, sampleRoot, visibleTargets } from "./home";
import {
  canCheckOrSave,
  type FileOpenProblem,
  type FileProblem,
  isDirty,
  newPanel,
  type Opened,
  openProblem,
  type Panel,
  panelOf,
  setFile,
  setPanel,
  treeBehind,
  treeFolders,
  treeRoot,
  useFiles,
} from "./panels";
import { type Opening, RemotePanels } from "./remote";

/*
 * The file panel's state (design/files.md, flows §20): each device's sample disk, and per session what the
 * panel shows: open or not, the folder outside the session folder a link opened, the folders expanded, “Show Only
 * Changed Files”, the keyboard cursor and the file open in it with its unsaved text. All of it is kept per session:
 * switching away and back finds it as it was, unsaved changes included (they never block switching).
 *
 * In the preview, node operations go into the action log.
 */

type WriteFailure = Extract<ReturnType<typeof write>, { error: string }>;

export { canCheckOrSave, isDirty, type Opened, type Panel, panelOf, treeRoot, useFiles } from "./panels";

const ids = { next: () => crypto.randomUUID() };
export const remote = hubLive ? new RemotePanels(hubLive, ids, bridge()?.hub.downloadFile) : null;

const t = () => makeT(STRINGS[useStore.getState().lang]);

export const sessionOf = (id: string) => fileTarget(useStore.getState().snap, id);

function platformOf(id: string): string | undefined {
  if (hubLive) return locationOf(hubLive, id)?.platform;
  const s = sessionOf(id);
  return s ? useStore.getState().snap.machines.find((m) => m.id === s.machine)?.platform : undefined;
}

/** The device can be reached: otherwise nothing new opens and nothing saves (files.md §2). */
export function reachable(id: string): boolean {
  const s = sessionOf(id);
  return !!s && problemOf(useStore.getState().snap, s.machine) === null && (!hubLive || locationOf(hubLive, id)?.connection !== undefined);
}

/**
 * A device's disk, made the first time it is needed. A checkout the disk does not have yet (a session made
 * since) is added from the sample, the rest of the disk kept as it is.
 */
export function diskFor(machine: string, root?: string): Disk {
  const have = useFiles.getState().disks[machine];
  if (have && (!root || have.dirs.some((d) => samePathFor(have.platform, d, root)))) return have;
  const disk = diskOf(FILES, useStore.getState().snap, machine, have);
  useFiles.setState((s) => ({ disks: { ...s.disks, [machine]: disk } }));
  return disk;
}

/** Where a session's files start. */
export function rootOf(id: string): string | undefined {
  if (hubLive) return locationOf(hubLive, id)?.root;
  const s = sessionOf(id);
  if (!s) return undefined;
  const disk = diskFor(s.machine);
  const { snap } = useStore.getState();
  const root = sampleRoot(snap, disk, id);
  if (root) diskFor(s.machine, root);
  return root;
}

export function rec(action: Parameters<typeof recordAction>[0]["action"], id: string, extra: { path?: string; base_version?: string | null; query?: string } = {}) {
  if (hubLive) return;
  recordAction({ action, session: id, machine: sessionOf(id)?.machine ?? "", ...extra });
}

function setDisk(machine: string, disk: Disk) {
  useFiles.setState((s) => ({ disks: { ...s.disks, [machine]: disk } }));
}

/** ⌥⌘B and the title bar's “Files”: the panel opens, or closes (asking first about unsaved changes). */
export function togglePanel(session: string) {
  const id = panelKey(useStore.getState(), session);
  if (panelOf(id)?.open) leave(id, () => closePanel(id));
  else openPanel(id);
}

function openPanel(id: string) {
  if (!reachable(id)) return;
  openFolders(id);
  if (hubLive) return;
  const file = panelOf(id)?.file;
  if (!file) return;
  if (!isDirty(file)) reloadFile(id);
  rec("fs/watch", id, { path: file.path });
}

function listAndWatch(id: string, path: string) {
  rec("fs/list", id, { path });
  rec("fs/watch", id, { path });
}

/** The chat panel gives way: the panel shows one thing at a time (files.md §1). */
export function makeRoom(id: string) {
  const state = useStore.getState();
  const { owner, other } = panelOwner(state, id);
  if (other) closePanel(other);
  state.closeReader(owner);
}

/** Restore the tree independently of the file: a link can name a different file, or a folder (`show`). */
export function openFolders(id: string, show?: (p: Panel) => Partial<Panel>) {
  const root = rootOf(id);
  if (!root) return;
  const platform = platformOf(id);
  const p = panelOf(id);
  const opened = p ? { ...p, open: true, ...(platform === undefined ? {} : { platform }) } : newPanel(root, !!hubLive, platform);
  const panel = { ...opened, ...show?.(opened) };
  useFiles.setState((st) => ({ panels: { ...st.panels, [id]: panel } }));
  makeRoom(id);
  if (hubLive) return;
  const [top = root, ...open] = treeFolders(panel);
  rec("fs/list", id, { path: top });
  rec("fs/git_status", id);
  rec("fs/watch", id, { path: top });
  for (const path of open) listAndWatch(id, path);
}

function unwatchFolders(id: string, panel: Panel) {
  for (const path of treeFolders(panel)) rec("fs/unwatch", id, { path });
}

/** Another tree on the first level (or this one opened further): what is no longer in view stops being watched. */
export function changeTree(id: string, change: Partial<Panel>) {
  const before = panelOf(id);
  setPanel(id, change);
  const after = panelOf(id);
  if (!before || !after) return;
  const [was, now] = [treeFolders(before), treeFolders(after)];
  const has = (folders: string[], path: string) => folders.some((dir) => samePathFor(after.platform, dir, path));
  for (const path of was) if (!has(now, path)) rec("fs/unwatch", id, { path });
  for (const path of now) if (!has(was, path)) listAndWatch(id, path);
}

export function closePanel(id: string) {
  const p = panelOf(id);
  if (!p?.open) return;
  setPanel(id, { open: false, enlarged: false });
  unwatchFolders(id, p);
  if (p.file) rec("fs/unwatch", id, { path: p.file.path });
}

// Opening a plan or agent in a session puts its file panel away (unsaved text stays, as when switching away).
useStore.subscribe((s, prev) => {
  if (s.readers !== prev.readers) for (const [id, reader] of Object.entries(s.readers)) if (reader !== prev.readers[id]) closePanel(panelKey(s, id));
  const availabilityChanged = s.snap.machines !== prev.snap.machines || s.snap.domains !== prev.snap.domains;
  if (remote && (availabilityChanged || s.snap.sessions !== prev.snap.sessions || !samePlace(s, prev))) {
    remote.show(visibleTargets(s).filter(reachable));
  }
  if (availabilityChanged) {
    for (const [id, panel] of Object.entries(useFiles.getState().panels)) {
      if (panel.file?.saveError === "errors.host_unreachable" && reachable(id)) setFile(id, { saveError: null });
    }
  }
});

export function setExpanded(id: string, dir: string, open: boolean) {
  const p = panelOf(id);
  if (!p) return;
  const platform = p.platform;
  if (samePathFor(platform, dir, treeRoot(p)) || !within(dir, treeRoot(p), platform) || p.expanded.some((d) => samePathFor(platform, d, dir)) === open) return;
  setPanel(id, { error: null, expanded: open ? [...p.expanded, dir] : p.expanded.filter((d) => !within(d, dir, platform)) });
  if (open) listAndWatch(id, dir);
  else {
    for (const path of p.expanded) if (within(path, dir, platform)) rec("fs/unwatch", id, { path });
  }
}

export function setOnly(id: string, only: boolean) {
  setPanel(id, { only });
  if (only) rec("fs/git_status", id);
}

export function setCursor(id: string, cursor: string | null) {
  setPanel(id, { cursor });
}

/**
 * Leaving a file with unsaved changes (‹, ×, another file in the tree, ⌥⌘B) asks once (states.md §6).
 * Offer Save only if the draft can be written. `then` runs once it is saved or discarded.
 */
export function leave(id: string, then: () => void) {
  const f = panelOf(id)?.file;
  if (f?.saving) return;
  if (!f || (!isDirty(f) && !f.unknown)) return then();
  const tr = t();
  const name = nameOf(f.path, panelOf(id)?.platform);
  const body = tr("files.saveAskBody");
  const discard = () => {
    setFile(id, { text: f.saved, unknown: null, conflict: null, saveError: null, diff: null });
    then();
    return undefined;
  };
  if (!f.editable || f.unknown || f.conflict !== null || !reachable(id) || exceedsEditLimit(f.text, f.limit, f.crlf)) {
    useConfirm.getState().open({ title: tr("files.discardNamed", { name }), body, action: tr("files.dontSave"), run: discard });
    return;
  }
  useConfirm.getState().open({
    title: tr("files.saveAsk", { name }),
    body,
    action: tr("files.saveButton"),
    safe: true,
    otherLabel: tr("files.dontSave"),
    runOther: discard,
    run: () => {
      saveFile(id, then);
      return undefined;
    },
  });
}

function recordRead(id: string, path: string, head: Opened["head"]) {
  rec("fs/read", id, { path });
  if (head !== null) rec("fs/git_diff", id, { path });
}

/** Accept a tree entry or a link. Returns null on success, or the failure key when unreadable. */
export function openFile(id: string, path: string, opening: Opening = {}): FileOpenProblem | null {
  const { at, anchor, linked } = opening;
  const s = sessionOf(id);
  if (!s || !reachable(id)) return "detail.fileUnavailable";
  const panel = panelOf(id);
  if (panel?.file && samePathFor(panel.platform, panel.file.path, path)) {
    if (!panel.open) openPanel(id);
    if (at) setFile(id, { at, mode: "source" });
    else if (anchor) setFile(id, { anchor, mode: "preview" });
    return null;
  }
  if (remote) {
    leave(id, () => {
      if (!panel?.open) openFolders(id);
      runDetached("files.open", remote.panel(id)?.open(path, opening));
    });
    return null;
  }
  const got = read(diskFor(s.machine), path);
  if ("error" in got) return openProblem(got.error);
  leave(id, () => {
    if (!panel?.open) openFolders(id);
    else if (panel.file) rec("fs/unwatch", id, { path: panel.file.path });
    changeTree(id, {
      ...(linked && panel ? { folder: treeBehind(panel, path) } : {}),
      cursor: path,
      file: {
        path,
        text: got.text ?? [],
        saved: got.text ?? [],
        version: got.version,
        head: got.head,
        editable: got.editable,
        paged: got.size > FS_EDIT_MAX_BYTES,
        diff: null,
        conflict: null,
        ...(got.binary ? { binary: got.binary } : {}),
        ...(at ? { at } : {}),
        ...(anchor ? { anchor } : {}),
      },
    });
    recordRead(id, path, got.head);
    rec("fs/watch", id, { path });
  });
  return null;
}

/** ‹ from the tree of a folder outside the session folder: back to the session folder's. */
export function closeFolder(id: string) {
  changeTree(id, { folder: null, cursor: null, error: null });
}

export function setView(id: string, change: Pick<Opened, "mode"> | Pick<Opened, "language">) {
  setFile(id, change);
}

export function readMore(id: string) {
  remote?.panel(id)?.more();
}

/** ‹ back to the tree. */
export function closeFile(id: string) {
  leave(id, () => {
    const panel = panelOf(id);
    if (!panel?.file) return;
    const { path } = panel.file;
    setPanel(id, { file: null, cursor: within(path, treeRoot(panel), panel.platform) ? path : null });
    rec("fs/unwatch", id, { path });
  });
}

export function editFile(id: string, text: string[]) {
  setFile(id, { text, saveError: panelOf(id)?.file?.unknown ? "errors.saveUnknown" : null });
}

export function setDiff(id: string, diff: number | null) {
  setFile(id, { diff });
}

/** A confirmation only continues if the same draft was successfully written. */
export function saveFile(id: string, after?: () => void) {
  const s = sessionOf(id);
  const f = panelOf(id)?.file;
  if (!s || !f || !canCheckOrSave(f)) return;
  if (!reachable(id) || !f.editable) {
    setFile(id, { saveError: f.editable ? "errors.host_unreachable" : "errors.read_only_path" });
    return;
  }
  if (remote) {
    runDetached(
      "files.save",
      remote
        .panel(id)
        ?.save(f, f.version)
        .then((saved) => {
          if (saved) after?.();
        }),
    );
  } else if (writeBack(id, s.machine, f, f.version)) after?.();
}

function saveFailed(id: string, failure: WriteFailure) {
  if (failure.error === "file_changed") setFile(id, { conflict: failure.version, saveError: null });
  else setFile(id, { saveError: `errors.${failure.error}` });
}

function writeBack(id: string, machine: string, f: Opened, base: string): boolean {
  const res = write(diskFor(machine), f.path, f.text, base, f.limit);
  rec("fs/write", id, { path: f.path, base_version: base });
  if ("error" in res) {
    saveFailed(id, res);
    return false;
  }
  setDisk(machine, res.disk);
  setFile(id, { saved: f.text, version: res.version, conflict: null, saveError: null });
  rec("fs/git_status", id);
  return true;
}

/** Reload: one's own changes go, the file on disk comes in. */
export function reloadFile(id: string) {
  const s = sessionOf(id);
  const f = panelOf(id)?.file;
  if (!s || !f || !reachable(id)) return;
  if (remote) return remote.panel(id)?.reload();
  const got = read(diskFor(s.machine), f.path);
  if ("error" in got) return;
  setFile(id, { text: got.text ?? [], saved: got.text ?? [], version: got.version, head: got.head, conflict: null, saveError: null, diff: null });
  recordRead(id, f.path, got.head);
}

/** Overwrite Anyway: written again with the version now on disk. */
export function overwriteFile(id: string) {
  const s = sessionOf(id);
  const f = panelOf(id)?.file;
  if (!s || !f || f.conflict === null || !reachable(id)) return;
  if (remote) return runDetached("files.overwrite", remote.panel(id)?.save(f, f.conflict));
  writeBack(id, s.machine, f, f.conflict);
}

/** Save as Copy: “name copy.ext” beside it (a new file, no version), then that one is open. */
export function saveCopy(id: string) {
  const s = sessionOf(id);
  const f = panelOf(id)?.file;
  if (!s || !f || !reachable(id)) return;
  if (remote) return runDetached("files.copy", remote.panel(id)?.save(f, null, t()("files.copyWord")));
  const disk = diskFor(s.machine);
  const at = copyPath(disk, f.path, t()("files.copyWord"));
  const res = write(disk, at, f.text, null, f.limit);
  rec("fs/write", id, { path: at, base_version: null });
  if ("error" in res) return saveFailed(id, res);
  setDisk(s.machine, res.disk);
  const got = read(res.disk, at);
  if ("error" in got) return;
  setPanel(id, { cursor: at, file: { path: at, text: f.text, saved: f.text, version: res.version, head: got.head, editable: got.editable, diff: null, conflict: null } });
  rec("fs/unwatch", id, { path: f.path });
  rec("fs/watch", id, { path: at });
  rec("fs/git_status", id);
}

/** Move to Trash: straight away, no confirmation (it can be brought back from the trash). */
export function trashPath(id: string, path: string) {
  const s = sessionOf(id);
  if (!s || !reachable(id)) return;
  if (remote) return runDetached("files.trash", remote.panel(id)?.trash(path));
  const res = trash(diskFor(s.machine), path);
  rec("fs/trash", id, { path });
  if ("error" in res) return;
  setDisk(s.machine, res.disk);
  const f = panelOf(id)?.file;
  const platform = panelOf(id)?.platform;
  setExpanded(id, path, false);
  if (f && within(f.path, path, platform)) {
    rec("fs/unwatch", id, { path: f.path });
    setPanel(id, { file: null });
  }
  rec("fs/git_status", id);
}

/**
 * The copy the open actions hand over (files.md §8): the file staged on the hub by its device, the staging the page
 * already has while it lasts. The samples record the `fs/download` they would send and have none.
 */
export async function stageFile(id: string, path: string): Promise<HandOff | null> {
  if (!remote) {
    rec("fs/download", id, { path });
    return null;
  }
  const panel = remote.panel(id);
  if (!panel) return null;
  const file = panelOf(id)?.file;
  return panel.ops.stage(path, file && samePathFor(panel.ops.platform, file.path, path) ? file.binary : undefined, Date.now());
}

/** A failed hand-off says so under the bar; the next one starting clears it. */
export function handOffFailed(id: string, path: string, problem: FileProblem | null) {
  const panel = panelOf(id);
  const file = panel?.file;
  if (!file || !samePathFor(panel.platform, file.path, path)) return;
  if (problem) setFile(id, { saveError: problem });
  else if (file.saveError === "errors.downloadFailed" || file.saveError === "files.openFailed") setFile(id, { saveError: null });
}

/** Watch the session directory without creating the preview disk during render. */
export function useFileSearch(session: Session) {
  const root = useStore(({ snap }) => (hubLive ? locationOf(hubLive, session.id)?.root : sessionDirectory(snap, session)));
  const platform = useStore(({ snap }) => (hubLive ? locationOf(hubLive, session.id)?.platform : snap.machines.find((m) => m.id === session.machine)?.platform));
  return root ? { root, platform, search: (query: string) => searchFiles(session.id, query) } : undefined;
}

/** `@` in the input box: one `fs/search` for what has been typed. */
function searchFiles(id: string, query: string) {
  const s = sessionOf(id);
  if (!s || !reachable(id)) return [];
  if (hubLive) return sessionFiles(hubLive, id, ids).search(query);
  const root = rootOf(id);
  if (!root) return [];
  const disk = diskFor(s.machine);
  rec("fs/search", id, { query });
  return search(disk, root, query).map((hit) => ({ kind: hit.kind, rel: relative(hit.path, root, disk.platform) }));
}

/**
 * A file changed on its device by something else (the agent, the terminal; the dev panel and the checks fake
 * it): a file open and unchanged reads it again in place; one with unsaved changes stays as it is and finds
 * out when it saves (`file_changed`).
 */
export function changedOnDisk(machine: string, path: string, text: string[]) {
  const disk = diskFor(machine);
  const current = read(disk, path);
  const res = write(disk, path, text, "error" in current ? null : current.version);
  if ("error" in res) return;
  setDisk(machine, res.disk);
  for (const [id, p] of Object.entries(useFiles.getState().panels)) {
    if (!p.open || sessionOf(id)?.machine !== machine || !p.file || !samePathFor(disk.platform, p.file.path, path) || isDirty(p.file) || !reachable(id)) continue;
    reloadFile(id);
  }
}
