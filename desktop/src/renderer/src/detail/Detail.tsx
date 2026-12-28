import { ArchiveRestore, CalendarClock, ChevronDown, ChevronLeft, Copy, Ellipsis, Folder, MessageSquare, PencilLine, SquarePen, SquareTerminal, X } from "lucide-react";
import { useRef } from "react";
import { togglePanel, useFiles } from "../files/store";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { LightsSpacer } from "../nav/lights";
import { currentPlatform } from "../platform";
import { attentionOf, connectionOf, hasChat, type Session, type Snapshot, sessionTitle } from "../shared";
import { shortcutLabel } from "../shortcuts";
import { canDock, readerOf } from "../state";
import { useStore } from "../store";
import { openTask, useTasks } from "../tasks/store";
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

/**
 * The right side: a title bar, then a session (chat or terminal face, the bottom area under the
 * chat) or, when there is no session to show, the new-session page (components §11, §12).
 */
export function Detail() {
  const detail = useStore((s) => s.detail);
  const snap = useStore((s) => s.snap);
  const found = detail.kind === "session" ? findSession(snap, detail.id) : null;
  // Below the wide width the reader and the file panel take the whole page, their own bar included: one ‹ at the top left.
  const readerOver = useStore((s) => !canDock(s) && readerOf(s, found?.session.id) !== null && (detail.kind !== "session" || detail.face === "chat"));
  const wide = useStore(canDock);
  const filesOpen = useFiles((s) => found?.live && s.panels[found.session.id]?.open === true);
  const filesOver = filesOpen && !wide;
  const face = detail.kind === "session" && found?.live ? (hasChat(found.session.agent) ? detail.face : "terminal") : "chat";
  // An enlarged panel covers this bar as well; it stays where it is, so nothing under it moves.
  const enlarged = useEnlarged(found, face);
  return (
    <main data-pane="" className="flex h-full min-w-0 flex-1 flex-col bg-win">
      {!readerOver && !filesOver && <TitleBar found={found} covered={enlarged} />}
      {found && detail.kind === "session" ? (
        closedTerminal(found) ? (
          <div className="conversation-column mt-auto pb-3">
            <ClosedBar session={found.session} />
          </div>
        ) : (
          <SessionPage key={found.session.id} found={found} face={face} />
        )
      ) : (
        <NewSessionPage key={detail.kind === "new" ? detail.seq : 0} from={detail.kind === "new" ? detail.from : null} />
      )}
    </main>
  );
}

function TitleBar({ found, covered }: { found: Found | null; covered: boolean }) {
  const t = useT();
  const tier = useStore((s) => s.tier);
  const back = useStore((s) => s.back);
  const faces = found?.live && hasChat(found.session.agent);
  return (
    <header className={`title-bar relative z-10 flex h-bar shrink-0 items-center gap-1 px-2 ${covered ? "invisible" : "drag"}`} inert={covered}>
      {/* With the sidebar folded the window controls and the fold button run into this bar: start after them. */}
      <LightsSpacer />
      {tier === "narrow" && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={back} />}
      {found ? <SessionTitle found={found} /> : <span className="flex-1" />}
      {faces && <FaceSwitch session={found.session.id} />}
      {found?.live && <FilesButton session={found.session} />}
      {found && !closedTerminal(found) && <MoreMenu found={found} />}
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
  const afterClose = useRef<(() => void) | null>(null);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <AgentMark agent={session.agent} attention={live && conn === "online" ? attentionOf(session) : "idle"} />
      <div className="flex min-w-0 flex-1 flex-col items-start">
        {closedTerminal(found) ? (
          <div className="flex max-w-full text-base font-semibold text-text">{title}</div>
        ) : (
          <DropMenu
            label={t("detail.sessionMenu")}
            finalFocus={() => (afterClose.current ? false : undefined)}
            className="-mx-tight flex max-w-full items-center gap-tight rounded-item px-tight text-base font-semibold text-text hover:bg-fill"
            trigger={
              <>
                {title}
                <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
              </>
            }
            onClosed={() => {
              const next = afterClose.current;
              afterClose.current = null;
              next?.();
            }}
            menu={<SessionMenu found={found} later={(fn) => (afterClose.current = fn)} />}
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
  const afterClose = useRef<(() => void) | null>(null);
  return (
    <DropMenu
      label={t("detail.more")}
      finalFocus={() => (afterClose.current ? false : undefined)}
      align="end"
      className="flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text"
      trigger={<Icon icon={Ellipsis} />}
      onClosed={() => {
        const next = afterClose.current;
        afterClose.current = null;
        next?.();
      }}
      menu={<SessionMenu found={found} later={(fn) => (afterClose.current = fn)} />}
    />
  );
}

/** The session menu (title, and the same choices as the row's context menu). */
function SessionMenu({ found, later }: { found: Found; later: (fn: () => void) => void }) {
  const t = useT();
  const s = useStore.getState();
  const listShows = useStore((st) => st.sidebar === "docked");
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
      {session.task && taskName && (
        <MenuItem icon={CalendarClock} onClick={() => openTask(session.task ?? "")}>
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
function FaceSwitch({ session }: { session: string }) {
  const t = useT();
  const face = useStore((s) => (s.detail.kind === "session" ? s.detail.face : "chat"));
  const turn = useStore((s) => s.setFace);
  const setFace = (to: "chat" | "terminal") => turn(session, to);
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
