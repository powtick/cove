// What a link in the conversation or a document names on the session's device, opened or read (design/files.md §2, §6).
import { isShown } from "../panes";
import { list } from "../shared";
import { useStore } from "../store";
import { homeKey } from "./home";
import { openSampleLink, readRemoteResource, readSampleResource } from "./link-lookup";
import { type FileOpenProblem, folderProblem, folderTree, panelOf } from "./panels";
import { changeTree, diskFor, leave, makeRoom, openFile, openFolders, reachable, rec, remote, rootOf, sessionOf } from "./store";

/** Opens the folder a link names on a sample disk (files.md §2): in the session folder's tree, or as a tree of its own outside it. */
function openSampleFolder(id: string, path: string): FileOpenProblem | null {
  const s = sessionOf(id);
  if (!s || !reachable(id)) return "detail.folderUnavailable";
  const got = list(diskFor(s.machine), path);
  if ("error" in got) return folderProblem(got.error);
  leave(id, () => {
    const panel = panelOf(id);
    if (!panel?.open) return openFolders(id, (p) => folderTree(p, path));
    if (panel.file) rec("fs/unwatch", id, { path: panel.file.path });
    changeTree(id, folderTree(panel, path));
  });
  return null;
}

/**
 * Opens what a link in the conversation or a document names, a file or a folder; returns null on success or the
 * failure key. `prose`: false for a tool row's path, which is never tried as anything but that file.
 */
export async function followLink(id: string, link: string, base?: string, prose = true): Promise<FileOpenProblem | null> {
  const s = sessionOf(id);
  const root = rootOf(id);
  if (!s || !root || !reachable(id)) return "detail.fileUnavailable";
  if (remote) {
    const target = await remote.resolveLink(id, link, base, prose);
    if (typeof target === "string") return target;
    const state = useStore.getState();
    const owner = state.snap.topics?.find((t) => t.home?.files === id)?.main;
    if (!isShown(state, id) && !(owner && homeKey(state, owner) === id && isShown(state, owner))) return "detail.fileUnavailable";
    const { path, line, anchor, suffix, folder, orFolder } = target;
    const opening = { at: line, anchor, linked: true };
    if (!folder && !orFolder) return openFile(id, path, { ...opening, suffix });
    // The panel changes only once there is something to show.
    const panels = remote;
    const found = await panels.find(id, target);
    if (found === null || typeof found === "string") return found;
    if (found.kind === "ok") return openFile(id, found.path, { ...opening, found });
    leave(id, () => {
      panels.showFolder(id, found);
      makeRoom(id);
    });
    return null;
  }
  const open = (path: string, at: number, anchor?: string) => openFile(id, path, { at, anchor, linked: true });
  return openSampleLink({ disk: diskFor(s.machine), root, link, base, prose, open, openFolder: (path) => openSampleFolder(id, path), onSearch: (query) => rec("fs/search", id, { query }) });
}

export const openLink = async (id: string, link: string, base?: string): Promise<boolean> => (await followLink(id, link, base)) === null;

/**
 * A file a document uses (a Markdown picture, an HTML page's picture or style), by its session path
 * (`linkedResource`), read with the panel's own file operations: never beside an attachment, never the network.
 * Text for styles, a picture as data the page can show without loading anything; null when it isn't there, can't be
 * read or is over the shared size for one file, so one missing file never takes the page with it.
 */
export async function relatedFile(id: string, path: string, as: "text" | "picture"): Promise<string | null> {
  const s = sessionOf(id);
  if (!s || !reachable(id)) return null;
  if (!remote) return readSampleResource(diskFor(s.machine), path, as);
  const ops = remote.panel(id)?.ops;
  return ops ? readRemoteResource(ops, path, as, dataUrl) : null;
}

function dataUrl(blob: Blob): Promise<string | null> {
  return new Promise((done) => {
    const reader = new FileReader();
    reader.onload = () => done(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => done(null);
    reader.readAsDataURL(blob);
  });
}
