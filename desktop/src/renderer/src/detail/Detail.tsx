import { ArchiveRestore, ChevronDown, ChevronLeft, Copy, Ellipsis, Folder, MessageSquare, PencilLine, SquarePen, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { togglePanel, useFiles } from "../files/store";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { Automation } from "../marks/automation";
import { LightsSpacer } from "../nav/lights";
import { currentPlatform } from "../platform";
import { docksIn, sidebarOf } from "../room";
import { attentionOf, connectionOf, hasChat, type Session, type Snapshot, sessionTitle } from "../shared";
import { shortcutLabel } from "../shortcuts";
import { type Face, type Pane, readerOf } from "../state";
import { useStore } from "../store";
import { openTask, useTasks } from "../tasks/store";
import { TopicItems } from "../topics/TopicItems";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { MiddleText } from "../ui/MiddleText";
import { ClosedBar } from "./ClosedSessionBar";
import { NewSessionPage } from "./NewSessionPage";
import { SessionPage } from "./SessionPage";
import { useEnlarged } from "./SessionPanels";

export interface Found {
  session: Session;
  /** false: archived (closed). */
  live: boolean;
}

/** A closed terminal has no conversation to display or resume. */
function closedTerminal(found: Found) {
  return !found.live && !hasChat(found.session.agent);
}

function findSession(snap: Snapshot, id: string): Found | null {
  const live = snap.sessions.find((s) => s.id === id);
  if (live) return { session: live, live: true };
  const archived = snap.archived.find((s) => s.id === id);
  return archived ? { session: archived, live: false } : null;
}

/** The sessions page: a session, or with none to show the new-session page (components §11, §12). */
export function Detail() {
  const detail = useStore((s) => s.detail);
  const found = useFound(detail.kind === "session" ? detail.id : undefined);
  if (detail.kind === "session" && found) return <SessionPane found={found} pane={detail} />;
  return (
    <main data-pane="" className={PANE}>
      <TitleBar />
      <NewSessionPage key={detail.kind === "new" ? detail.seq : 0} from={detail.kind === "new" ? detail.from : null} />
    </main>
  );
}

const PANE = "flex h-full min-w-0 flex-1 flex-col bg-win";

/** A session the list or the archive has; null for any other. */
export function useFound(id: string | undefined): Found | null {
  const snap = useStore((s) => s.snap);
  return id === undefined ? null : findSession(snap, id);
}

/**
 * A session in its place in the window: a title bar, then the chat or terminal face, the bottom area under the chat.
 * `end`: more at the end of the bar. `aside`: next to another session or a page, so the window's controls do not run into its
 * bar. Whichever of two the pointer or the focus goes to, the keyboard works on.
 */
export function SessionPane({ found, pane, start, end, aside = false }: { found: Found; pane: Pane; start?: ReactNode; end?: ReactNode; aside?: boolean }) {
  const { id } = found.session;
  // Without the width for both, the reader and the file panel take the whole page, their own bar included: one ‹ at the top left.
  const wide = useStore(docksIn);
  const readerOver = useStore((s) => !wide && readerOf(s, id) !== null && pane.face === "chat");
  const filesOver = useFiles((s) => found.live && !wide && s.panels[id]?.open === true);
  const face = found.live ? (hasChat(found.session.agent) ? pane.face : "terminal") : "chat";
  // An enlarged panel covers this bar as well; it stays where it is, so nothing under it moves.
  const enlarged = useEnlarged(found, face);
  const focusPane = useStore((s) => s.focusPane);
  const Place = aside ? "section" : "main";
  return (
    <Place data-pane={id} className={PANE} onPointerDownCapture={() => focusPane(aside)} onFocusCapture={() => focusPane(aside)}>
      {!readerOver && !filesOver && <TitleBar found={found} face={face} covered={enlarged} aside={aside} start={start} end={end} />}
      {closedTerminal(found) ? (
        <div className="conversation-column mt-auto pb-3">
          <ClosedBar session={found.session} />
        </div>
      ) : (
        <SessionPage key={id} found={found} face={face} />
      )}
    </Place>
  );
}

export function TitleBar({
  found = null,
  face = "chat",
  covered = false,
  aside = false,
  start,
  end,
  children,
}: {
  found?: Found | null;
  face?: Face;
  covered?: boolean;
  aside?: boolean;
  start?: ReactNode;
  end?: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  const tier = useStore((s) => s.tier);
  const back = useStore((s) => s.back);
  const faces = found?.live && hasChat(found.session.agent);
  return (
    <header className={`title-bar relative z-10 flex h-bar shrink-0 items-center gap-1 px-2 ${covered ? "invisible" : "drag"}`} inert={covered}>
      {/* With the sidebar folded the window controls and the fold button run into this bar: start after them. */}
      {!aside && <LightsSpacer />}
      {tier === "narrow" && !aside && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={back} />}
      {start}
      {found ? <SessionTitle found={found} /> : (children ?? <span className="flex-1" />)}
      {faces && <FaceSwitch session={found.session.id} face={face} />}
      {found?.live && <FilesButton session={found.session} />}
      {found && !closedTerminal(found) && <MoreMenu found={found} />}
      {end}
    </header>
  );
}

/**
 * Logo, the title (`base` 600; it opens the session menu), and under it “Branch · Device” only, no icons
 * (components §5): the repo is in the sidebar, a scheduled task's name in the menu. Nothing here says the
 * device or the hub cannot be reached: the bottom area does (states.md §2).
 */
function SessionTitle({ found }: { found: Found }) {
  const t = useT();
  const snap = useStore((s) => s.snap);
  const { session, live } = found;
  const title = <span className="min-w-0 truncate">{sessionTitle(session, t)}</span>;
  const machine = snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine;
  const conn = connectionOf(snap, session.machine);
  const menu = useAfterClose();
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <AgentMark agent={session.agent} attention={live && conn === "online" ? attentionOf(session) : "idle"} />
      <div className="flex min-w-0 flex-1 flex-col items-start">
        {closedTerminal(found) ? (
          <div className="flex max-w-full text-base font-semibold text-text">{title}</div>
        ) : (
          <DropMenu
            label={t("detail.sessionMenu")}
            finalFocus={menu.finalFocus}
            className="-mx-tight flex max-w-full items-center gap-tight rounded-item px-tight text-base font-semibold text-text hover:bg-fill"
            trigger={
              <>
                {title}
                <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
              </>
            }
            onClosed={menu.closed}
            menu={<SessionMenu found={found} later={menu.later} />}
          />
        )}
        <div className="flex max-w-full min-w-0 items-center gap-tight text-caption text-text2" data-subline="">
          {session.branch && (
            <>
              <MiddleText text={session.branch} />
              <span aria-hidden="true">·</span>
            </>
          )}
          <span className="device-tag flex min-w-0 shrink-0">
            <MiddleText text={machine} />
          </span>
        </div>
      </div>
    </div>
  );
}

/** “Files”: the file panel on the right opens and closes (⌥⌘B), `sel` underneath while it is open (components §5). */
function FilesButton({ session }: { session: Session }) {
  const { id, machine } = session;
  const t = useT();
  const open = useFiles((s) => s.panels[id]?.open === true);
  const online = useStore((s) => connectionOf(s.snap, machine) === "online");
  return <IconButton icon={Folder} label={t("files.title")} disabled={!open && !online} pressed={open} onClick={() => togglePanel(id)} />;
}

/** ⋯ at the end of the bar: the same session menu as the title, for whoever looks right first. */
function MoreMenu({ found }: { found: Found }) {
  const t = useT();
  const menu = useAfterClose();
  return (
    <DropMenu
      label={t("detail.more")}
      finalFocus={menu.finalFocus}
      align="end"
      className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
      trigger={<Icon icon={Ellipsis} />}
      onClosed={menu.closed}
      menu={<SessionMenu found={found} later={menu.later} />}
    />
  );
}

/** What a menu's item starts once the menu has closed: a field or a dialog that takes the focus, which the menu then leaves alone. */
function useAfterClose() {
  const next = useRef<(() => void) | null>(null);
  return {
    later: (run: () => void) => {
      next.current = run;
    },
    finalFocus: () => (next.current ? false : undefined),
    // The menu asks where its focus goes only after it says it has closed.
    closed: () =>
      setTimeout(() => {
        const run = next.current;
        next.current = null;
        run?.();
      }, 0),
  };
}

/** The session menu (title, and the same choices as the row's context menu). `later`: once the menu has closed. */
export function SessionMenu({ found, later }: { found: Found; later: (fn: () => void) => void }) {
  const t = useT();
  const s = useStore.getState();
  const listShows = useStore((st) => (st.module === "sessions" || st.module === "topics") && sidebarOf(st) === "docked");
  const { session } = found;
  const closing = useStore((st) => !!st.closing[session.id]);
  const taskName = useTasks((st) => (session.task ? st.tasks.find((x) => x.id === session.task)?.name : undefined));
  if (!found.live)
    return (
      <MenuItem icon={ArchiveRestore} onClick={() => s.restore(session.id)}>
        {t("menu.restoreSession")}
      </MenuItem>
    );
  return (
    <>
      {connectionOf(s.snap, session.machine) === "online" && (
        <MenuItem icon={SquarePen} onClick={() => s.newSession({ kind: "session", id: session.id })}>
          {t("menu.newHere")}
        </MenuItem>
      )}
      {listShows && (
        <MenuItem icon={PencilLine} onClick={() => later(() => s.startRename(session.id))}>
          {t("menu.rename")}
        </MenuItem>
      )}
      <TopicItems session={session} later={later} />
      {session.task && taskName && (
        <MenuItem icon={Automation} onClick={() => openTask(session.task ?? "")}>
          {t("tasks.fromTask", { name: taskName })}
        </MenuItem>
      )}
      <MenuItem icon={Copy} onClick={() => s.copyId(session.id)}>
        {t("menu.copyId")}
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={X} danger disabled={closing} shortcut={shortcutLabel("closeSession", currentPlatform())} onClick={() => s.close(session.id)}>
        {t("menu.closeSession")}
      </MenuItem>
    </>
  );
}

/**
 * Chat / terminal: two icons in one pill; the tooltips carry the names and shortcuts. One column: one
 * button showing the other face, to leave the title its room.
 */
function FaceSwitch({ session, face }: { session: string; face: Face }) {
  const t = useT();
  const turn = useStore((s) => s.setFace);
  const setFace = (to: Face) => turn(session, to);
  const narrow = useStore((s) => s.tier === "narrow");
  if (narrow)
    return face === "chat" ? (
      <IconButton icon={SquareTerminal} label={t("detail.terminal")} onClick={() => setFace("terminal")} />
    ) : (
      <IconButton icon={MessageSquare} label={t("detail.chat")} onClick={() => setFace("chat")} />
    );
  const options = [
    { face: "chat", icon: MessageSquare, label: t("detail.chat") },
    { face: "terminal", icon: SquareTerminal, label: t("detail.terminal") },
  ] as const;
  return (
    <div role="radiogroup" aria-label={t("detail.face")} className="segmented no-drag flex shrink-0 items-center rounded-field bg-fill">
      {options.map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a two-way segmented control; native radios cannot be styled as one pill.
        <button
          key={o.face}
          type="button"
          role="radio"
          aria-checked={face === o.face}
          aria-label={o.label}
          title={o.label}
          onClick={() => setFace(o.face)}
          className={`pressable flex h-hit items-center rounded-item px-1 outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${face === o.face ? "bg-surface text-text shadow-xs" : "text-text3 hover:bg-fill hover:text-text"}`}
        >
          <Icon icon={o.icon} />
        </button>
      ))}
    </div>
  );
}
