import { ArchiveRestore, Check, Copy, PencilLine, Pin, PinOff, SquarePen, SquareTerminal, Trash2, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { currentPlatform } from "../platform";
import { connectionOf, DELAY, type NavRow, restoreNeeds, type Snapshot, type Translate, terminalLabel, terminalsAt } from "../shared";
import { shortcutLabel } from "../shortcuts";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import { type MenuActions, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { askRemoveProject, canRemoveProject } from "./remove-project";
import { openTerminalAt } from "./terminal-here";

/*
 * The session list's context menu (components §1 “Operations”): a repository's or worktree's Open Terminal Here,
 * running terminals, Pin and Remove; a session's title menu; an archived session's Resume.
 */

/** The list's one context menu: the row under the pointer decides what is in it. */
export function useRowMenu(rows: NavRow[], dragging: boolean) {
  const [key, setKey] = useState<string | null>(null);
  const removing = useStore((s) => !!key && s.removals[key] === "pending");
  const closing = useStore((s) => !!key && key.startsWith("s:") && !!s.closing[key.slice(2)]);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const actions = useRef<MenuActions | null>(null);
  /** Things that take the focus or change the row (rename field, remove project) start once the menu has fully closed. */
  const afterClose = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => actions.current?.close(), DELAY.copied);
    return () => clearTimeout(timer);
  }, [copied]);
  const canOpen = (target: Element | null) => {
    const at = target?.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    const row = at ? rows.find((r) => r.key === at) : undefined;
    if (!row || !hasMenu(row) || dragging) return false;
    setKey(row.key);
    setCopied(false);
    return true;
  };
  const closed = () => {
    const next = afterClose.current;
    afterClose.current = null;
    if (next) setTimeout(next, 0);
  };
  const row = key ? rows.find((r) => r.key === key) : undefined;
  return { key, row, open, setOpen, copied, setCopied, actions, afterClose, removing, closing, canOpen, closed };
}

/** The list's one context menu: what is in it depends on the row it was opened on. */
export function rowMenu({
  row,
  removing,
  closing,
  t,
  copied,
  setCopied,
  afterClose,
  pin,
}: {
  row: NavRow | undefined;
  removing: boolean;
  closing: boolean;
  t: Translate;
  copied: boolean;
  setCopied: (copied: boolean) => void;
  afterClose: RefObject<(() => void) | null>;
  pin: (group: string, name: string) => void;
}): ReactNode {
  const s = useStore.getState();
  if (row?.kind === "session") return sessionMenu(row.node.session.id, { t, copied, setCopied, afterClose, closing });
  // A session whose branch is gone opens instead: its page asks where it goes back.
  if (row?.kind === "archived")
    return (
      <MenuItem icon={ArchiveRestore} onClick={() => (restoreNeeds(s.snap, row.node.session.id) === "location" ? s.openSession(row.node.session.id) : s.restore(row.node.session.id))}>
        {t("menu.restoreSession")}
      </MenuItem>
    );
  if (row?.kind !== "group" && row?.kind !== "branch") return null;
  const { group } = row;
  const online = reachable(s.snap, group.machine.id);
  const branch = row.kind === "group" ? row.repo.mainBranch : row.branch.worktree.branch;
  const from: Extract<NewFrom, { kind: "branch" | "project" }> =
    row.kind === "group" ? { kind: "project", machine: group.machine.id, repo: group.repo, project: group.project } : { kind: "branch", key: row.branch.key };
  return (
    <>
      <MenuItem icon={SquareTerminal} disabled={!online} onClick={() => openTerminalAt(from)}>
        {t("menu.terminalHere")}
      </MenuItem>
      {/* Its terminals already running, opened again where they are; they are never rows of the list. */}
      {terminalsAt(s.snap, row.kind === "group" ? { repo: row.repo.key } : { branch: row.branch.key }).map((terminal) => (
        <MenuItem key={terminal.id} icon={SquareTerminal} onClick={() => s.openSession(terminal.id, "terminal")}>
          {terminalLabel(terminal, row.kind === "group" ? branch : terminal.branch)}
        </MenuItem>
      ))}
      {row.kind === "group" && (
        <>
          <MenuSeparator />
          <MenuItem icon={row.repo.pinned ? PinOff : Pin} onClick={() => pin(row.repo.key, group.repo)}>
            {t(row.repo.pinned ? "menu.unpin" : "menu.pin")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger disabled={removing || !canRemoveProject(s.snap, row.key)} onClick={() => (afterClose.current = () => askRemoveProject(t, row.key))}>
            {t("menu.removeProject")}
          </MenuItem>
        </>
      )}
    </>
  );
}

/** Whether a row has a context menu: a session's, a repository's or a worktree's. */
function hasMenu(row: NavRow): boolean {
  return row.kind === "session" || row.kind === "archived" || row.kind === "group" || row.kind === "branch";
}

const reachable = (snap: Snapshot, machine: string) => connectionOf(snap, machine) === "online";

/** A session's menu: a new session there, rename, open its terminal, copy its id, close it (components §5). */
function sessionMenu(
  id: string,
  { t, copied, setCopied, afterClose, closing }: { t: Translate; copied: boolean; setCopied: (copied: boolean) => void; afterClose: RefObject<(() => void) | null>; closing: boolean },
): ReactNode {
  const s = useStore.getState();
  return (
    <>
      {reachable(s.snap, s.snap.sessions.find((session) => session.id === id)?.machine ?? "") && (
        <MenuItem icon={SquarePen} onClick={() => s.newSession({ kind: "session", id })}>
          {t("menu.newHere")}
        </MenuItem>
      )}
      <MenuItem icon={SquareTerminal} onClick={() => s.openSession(id, "terminal")}>
        {t("menu.openTerminal")}
      </MenuItem>
      <MenuItem icon={PencilLine} onClick={() => (afterClose.current = () => s.startRename(id))}>
        {t("menu.rename")}
      </MenuItem>
      <MenuItem
        icon={copied ? Check : Copy}
        closeOnClick={false}
        onClick={() => {
          if (copied) return;
          s.copyId(id);
          setCopied(true);
        }}
      >
        {t("menu.copyId")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={X} danger disabled={closing} shortcut={shortcutLabel("closeSession", currentPlatform())} onClick={() => s.close(id)}>
        {t("menu.closeSession")}
      </MenuItem>
    </>
  );
}
