import tokens from "@design/tokens/tokens.json";
import { ClipboardPaste, Copy, Eraser } from "lucide-react";
import { type DragEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { feeds } from "../data/live";
import { retrySessionFeed, useFeed, useSessionFeed } from "../data/page";
import { unscoped } from "../data/view";
import { useT } from "../i18n";
import { currentPlatform } from "../platform";
import { isThisDevice } from "../settings/store";
import { connectionOf, type Session } from "../shared";
import { useStore } from "../store";
import { terminalOf } from "../transcript";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Button } from "../ui/Form";
import { Presence } from "../ui/Presence";
import { useProblem } from "./connection";
import { ProblemLine } from "./ProblemLine";
import { registerFind, TerminalFind } from "./TerminalFind";
import { droppedPaths } from "./terminal-input";
import { type Live, type TerminalSourceOf, useXterm } from "./terminal-xterm";

/**
 * The terminal face (components §10): the agent's own screen in xterm.js, JetBrains Mono, the theme's
 * terminal palette. In the App it is the session's PTY over the hub, byte for byte, and keys go back
 * to it; the preview writes a sample screen. Hidden (`shown` false, the conversation on top) it stays
 * open: turning back shows the same screen and scroll position at once, and it asks for no size.
 */
export function TerminalFace({ session, shown = true }: { session: Session; shown?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const t = useT();
  const isHub = feeds !== null && unscoped(session.id) !== null;
  // The session's own feed carries the terminal of a session on a hub.
  const feed = useFeed(session.id);
  const source = useCallback<TerminalSourceOf>(() => (isHub ? feed : null), [isHub, feed]);
  const online = useStore((s) => connectionOf(s.snap, session.machine) === "online");
  // Out of reach, the line under the terminal says so (states.md §2); the note over it is for the rest.
  const problem = useProblem(session.machine);
  const { terminal, phase } = useSessionFeed(session);
  const unavailable = isHub && online && (phase === "failed" || (phase === "live" && !terminal));
  const note = unavailable ? "detail.terminalUnavailable" : terminal?.writable === false ? "detail.terminalReadOnly" : undefined;
  const writable = isHub && terminal?.writable === true;
  const theme = useStore((s) => s.theme);
  const lang = useStore((s) => s.lang);
  const cwd = useStore((s) => s.snap.worktrees.find((w) => w.machine === session.machine && w.repo === session.repo && w.branch === session.branch)?.path || "~");
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const live = useXterm(ref, session.id, source, shownRef);
  const [finding, setFinding] = useState(0);
  const [selection, setSelection] = useState(false);
  // The sample screen is drawn once per session: later changes to the row (its state, its title) do not redraw it.
  const latest = useRef(session);
  latest.current = session;

  // A new theme repaints the same terminal: nothing is drawn again, the scroll position stays.
  useEffect(() => {
    if (!live) return;
    live.term.options.theme = tokens.terminal[theme];
    live.fit();
  }, [live, theme]);
  useEffect(() => {
    if (!live || isHub) return;
    live.term.reset();
    live.term.write(terminalOf(latest.current, lang, cwd).join("\r\n"));
  }, [live, isHub, lang, cwd]);
  // Turned to: fit what changed while it was hidden, and the keys go to it.
  useEffect(() => {
    if (!live || !shown) return;
    live.fit();
    live.term.focus();
  }, [live, shown]);
  useEffect(() => {
    const face = ref.current?.closest(".terminal-face");
    if (!live || !face) return;
    return registerFind(face, () => setFinding((n) => n + 1));
  }, [live]);

  const closeFind = () => {
    setFinding(0);
    live?.term.focus();
  };
  // Padding and the spare space above and below the grid belong to the terminal too.
  const focusOnPadding = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !live || !(e.target instanceof Element) || e.target.closest(".xterm, [role=status], input, button")) return;
    e.preventDefault();
    live.term.focus();
  };
  const drop = dropHandlers(live, writable && isThisDevice(session.machine));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the padding passes a click on to the terminal, which has its own focus.
    <div className={`terminal-face relative flex min-h-0 min-w-0 flex-1 flex-col bg-term ${shown ? "" : "invisible"}`} inert={!shown} onMouseDown={focusOnPadding} {...drop}>
      <ContextMenu
        className="flex min-h-0 min-w-0 flex-1 px-term-x py-term-y"
        menu={live && <TerminalMenu live={live} selection={selection} writable={writable} />}
        canOpen={() => live !== null}
        onOpenChange={(open) => {
          if (open) setSelection(live?.term.hasSelection() ?? false);
        }}
        onClosed={() => live?.term.focus()}
      >
        <div ref={ref} className="flex size-full flex-col justify-center [&>.xterm]:shrink-0" data-terminal={session.id} />
      </ContextMenu>
      {live && finding > 0 && <TerminalFind search={live.search} focus={finding} onClose={closeFind} />}
      {note && (
        <div role="status" className="absolute inset-x-3 top-2 flex justify-between gap-1 rounded-item bg-surface px-2 py-1 text-base text-text2">
          {t(note)}
          {unavailable && <Button onClick={() => retrySessionFeed(session)}>{t("conn.retry")}</Button>}
        </div>
      )}
      <Presence className="error-in shrink-0">
        {problem && (
          <div className="shrink-0 px-3 pb-1">
            <ProblemLine problem={problem} />
          </div>
        )}
      </Presence>
    </div>
  );
}

/** Right-click in the terminal: copy the selection, paste (bracketed, as ⌘V), clear the screen and scrollback. */
function TerminalMenu({ live, selection, writable }: { live: Live; selection: boolean; writable: boolean }) {
  const t = useT();
  const copy = () => runDetached("copy_terminal", navigator.clipboard?.writeText(live.term.getSelection()));
  const paste = () =>
    runDetached(
      "paste_terminal",
      navigator.clipboard?.readText().then((text) => live.term.paste(text)),
    );
  return (
    <>
      <MenuItem icon={Copy} disabled={!selection} onClick={copy}>
        {t("menu.copy")}
      </MenuItem>
      <MenuItem icon={ClipboardPaste} disabled={!writable} onClick={paste}>
        {t("menu.paste")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={Eraser} onClick={() => live.term.clear()}>
        {t("menu.clearTerminal")}
      </MenuItem>
    </>
  );
}

/** Files dropped from Finder go in as their paths (shell-quoted), when the session runs on this computer. */
function dropHandlers(live: Live | null, allowed: boolean) {
  const files = (e: DragEvent<HTMLDivElement>) => e.dataTransfer.types.includes("Files");
  return {
    onDragOver: (e: DragEvent<HTMLDivElement>) => {
      if (!files(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = allowed && live ? "copy" : "none";
    },
    onDrop: (e: DragEvent<HTMLDivElement>) => {
      if (!files(e)) return;
      e.preventDefault();
      if (!allowed || !live) return;
      const text = droppedPaths([...e.dataTransfer.files].map((f) => currentPlatform().pathForFile(f) ?? ""));
      if (text) live.term.paste(text);
      live.term.focus();
    },
  };
}
