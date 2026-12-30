import { panesOf } from "../panes";
import { docksIn } from "../room";
import { readerOf } from "../state";
import { type Reader, useStore } from "../store";
import { panelKey } from "./home";
import { type Panel, panelOf, setPanel } from "./panels";

/*
 * “Enlarge Preview” (files.md §1): the file panel or an attachment over the whole window and back. The file panel keeps
 * it in its own state, an attachment in its reader; both belong to their session.
 */

/** “Enlarge Preview” and “Restore Right Panel”: the file panel over the whole window or back beside the conversation. */
export function setEnlarged(id: string, enlarged: boolean) {
  setPanel(id, { enlarged });
}

/** “Enlarge Preview” and “Restore Right Panel” of the attachment open in session `id`: kept in its reader. */
export function setAttachmentEnlarged(id: string, enlarged: boolean) {
  const { readers, openReader } = useStore.getState();
  const reader = readers[id];
  if (reader?.kind === "attachment") openReader({ ...reader, enlarged });
}

/**
 * Whether a session's right panel is enlarged over the window (files.md §1): its open file panel, or else the
 * attachment on its chat face (`reader`); only while the window could dock it beside the conversation (`wide`).
 */
export const enlargedOf = (wide: boolean, files: Panel | undefined, reader: Reader | null) => wide && (files ? files.enlarged : reader?.kind === "attachment" && reader.enlarged === true);

/** What is enlarged over the window now: the file panel or the attachment of a session on screen, or nothing. */
function enlargedNow(): { id: string; files: Panel | undefined } | null {
  const s = useStore.getState();
  for (const { id, face } of panesOf(s)) {
    const key = panelKey(s, id);
    const panel = panelOf(key);
    const files = panel?.open && (key !== id || s.snap.sessions.some((x) => x.id === id)) ? panel : undefined;
    if (enlargedOf(docksIn(s), files, face === "chat" ? readerOf(s, id) : null)) return { id: key, files };
  }
  return null;
}

/** The window's shortcuts leave alone what an enlarged panel covers (flows “Key handling”). */
export const isEnlarged = () => enlargedNow() !== null;

/** Esc (flows “Key handling”): the enlarged panel goes back beside the conversation; false when none is. */
export function restoreEnlarged(): boolean {
  const now = enlargedNow();
  if (!now) return false;
  if (now.files) setEnlarged(now.id, false);
  else setAttachmentEnlarged(now.id, false);
  return true;
}
