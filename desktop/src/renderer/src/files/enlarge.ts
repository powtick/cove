import { canDock } from "../state";
import { type Reader, useStore } from "../store";
import { type Panel, panelOf, setPanel } from "./panels";

/*
 * “Enlarge Preview” (files.md §1): the file panel or an attachment over the whole window and back. The file panel keeps
 * it in its own state, an attachment in its reader; both belong to their session.
 */

/** “Enlarge Preview” and “Restore Right Panel”: the file panel over the whole window or back beside the conversation. */
export function setEnlarged(id: string, enlarged: boolean) {
  setPanel(id, { enlarged });
}

/** “Enlarge Preview” and “Restore Right Panel” of the attachment on screen: kept in its reader. */
export function setAttachmentEnlarged(enlarged: boolean) {
  const { reader, openReader } = useStore.getState();
  if (reader?.kind === "attachment") openReader({ ...reader, enlarged });
}

/**
 * Whether a session's right panel is enlarged over the window (files.md §1): its open file panel, or else the
 * attachment on its chat face (`reader`); only while the window could dock it beside the conversation (`wide`).
 */
export const enlargedOf = (wide: boolean, files: Panel | undefined, reader: Reader | null) => wide && (files ? files.enlarged : reader?.kind === "attachment" && reader.enlarged === true);

/** What is enlarged over the window now: the file panel or the attachment of the session on screen, or nothing. */
function enlargedNow(): { id: string; files: Panel | undefined } | null {
  const s = useStore.getState();
  const d = s.detail;
  if (s.module !== "sessions" || d.kind !== "session") return null;
  const panel = panelOf(d.id);
  const files = panel?.open && s.snap.sessions.some((x) => x.id === d.id) ? panel : undefined;
  const reader = d.face === "chat" && s.reader?.id === d.id ? s.reader : null;
  return enlargedOf(canDock(s), files, reader) ? { id: d.id, files } : null;
}

/** The window's shortcuts leave alone what an enlarged panel covers (flows “Key handling”). */
export const isEnlarged = () => enlargedNow() !== null;

/** Esc (flows “Key handling”): the enlarged panel goes back beside the conversation; false when none is. */
export function restoreEnlarged(): boolean {
  const now = enlargedNow();
  if (!now) return false;
  if (now.files) setEnlarged(now.id, false);
  else setAttachmentEnlarged(false);
  return true;
}
