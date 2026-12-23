import { createContext, type ReactNode, useContext, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { problemOf } from "../detail/connection";
import { followLink } from "../files/links";
import type { FileOpenProblem } from "../files/panels";
import { useT } from "../i18n";
import { useStore } from "../store";

/**
 * Where a link in Markdown leads (design/files.md §6). In the conversation a link names a file on the session's
 * device, from its folder; a document in the file page passes its own, so its relative links start at its folder
 * and `#heading` scrolls inside it.
 */
export interface FileLinks {
  /** Links can be followed now (the device is reachable). */
  readonly available: boolean;
  /** The device platform whose path syntax applies to links in this view. */
  readonly platform?: string | undefined;
  /** Follows a link; null when it opened, or the failure key when it could not. */
  open(link: string): Promise<FileOpenProblem | null>;
  /** Inside a document: a picture it names (its `src` as written) as data to draw, or null when it can't be shown. */
  picture?(src: string): Promise<string | null>;
}

export const LinksContext = createContext<FileLinks | null>(null);

/** The active session's device platform, or undefined when no session is open. */
export function useSessionPlatform(): string | undefined {
  return useStore((s) => {
    const detail = s.detail;
    if (detail.kind !== "session") return undefined;
    const session = s.snap.sessions.find((x) => x.id === detail.id) ?? s.snap.archived.find((x) => x.id === detail.id);
    return session ? s.snap.machines.find((m) => m.id === session.machine)?.platform : undefined;
  });
}

function useConversationLinks(prose: boolean): FileLinks {
  const available = useStore((s) => {
    const detail = s.detail;
    const session = detail.kind === "session" && s.snap.sessions.find((x) => x.id === detail.id);
    return !!session && problemOf(s.snap, session.machine) === null;
  });
  return {
    available,
    open: async (link) => {
      const { detail } = useStore.getState();
      return detail.kind === "session" ? await followLink(detail.id, link, undefined, prose) : "detail.fileUnavailable";
    },
  };
}

/**
 * A file or folder named in Markdown: its words as written (a link's title, or the path, in code type where it is inline
 * code), in the link color and underlined, with no icon. It opens on the session's device, never as a local URL. While the device is out of reach
 * it is drawn the same but does nothing. `plain`: a path in a tool line, which keeps the line's own color and is
 * underlined only under the pointer.
 */
export function FileLink({ link, code = false, plain = false, className = "", children }: { link: string; code?: boolean; plain?: boolean; className?: string; children: ReactNode }) {
  const t = useT();
  const own = useContext(LinksContext);
  const conversation = useConversationLinks(!plain);
  const links = own ?? conversation;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FileOpenProblem | null>(null);
  const follow = async () => {
    if (busy || !links.available) return;
    setError(null);
    setBusy(true);
    try {
      setError(await links.open(link));
    } catch {
      setError("detail.fileUnavailable");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <a
        href={`#${encodeURIComponent(link)}`}
        title={link}
        data-file={link}
        aria-busy={busy || undefined}
        aria-disabled={!links.available || undefined}
        className={`${plain ? "path-link" : "md-link"} ${code ? "md-link-code" : ""} ${className}`}
        onClick={(e) => {
          e.preventDefault();
          runDetached("session.file", follow());
        }}
      >
        {children}
      </a>
      {error && (
        <span role="alert" className="text-caption text-err">
          {" "}
          {t(error)}
        </span>
      )}
    </>
  );
}
