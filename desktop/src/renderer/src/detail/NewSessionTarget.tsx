import { ChevronDown, Folder, FolderPlus, type LucideIcon, Monitor, Plus } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useT } from "../i18n";
import { checkoutsOf, checkoutTarget, connectionOf, inProject, isMain, mainTarget, type Project, projectOf, projectsOn, type Snapshot, type Target } from "../shared";
import { DropMenu, type MenuActions, MenuGroup, MenuItem, MenuSeparator, SubMenu } from "../ui/ContextMenu";
import { ResultDot } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { syncSpinElement } from "../ui/spinSync";
import { ProjectFilter } from "./ProjectFilter";

/**
 * Where the session goes, over the box (components §11): “Devices ⌄” and “Projects ⌄”, menus that drop from their chip.
 * Each pick takes effect at once and the focus goes back to the prompt. The device's menu: the domain's devices, a
 * green dot after the name of those online, a hollow one greyed for those off, under each domain's name when there are
 * several to pick from (a topic's first page). The project's: the device's projects,
 * a git one opening its checkouts beside it (the pointer resting on it or →; a click takes its main checkout), then
 * “Import Project…”. With the device out of reach only the device can be changed.
 */
export function TargetChips({
  deviceOnly = false,
  snap,
  target,
  locked,
  gone,
  prompt,
  onDevice,
  onTarget,
  onFresh,
  onImport,
}: {
  snap: Snapshot;
  deviceOnly?: boolean;
  target: Target;
  /** The device is out of reach: the project is seen, not changed. */
  locked: boolean;
  /** Said in red in the project's place: the one it was made for is no longer there. */
  gone?: string | undefined;
  /** Where the focus goes after a pick. */
  prompt: () => HTMLElement | null;
  onDevice: (id: string) => void;
  onTarget: (target: Target) => void;
  /** “New Worktree…” and “Import Project…”; an automation offers neither. */
  onFresh?: (project: Project) => void;
  onImport?: () => void;
}) {
  const t = useT();
  /** Where the focus goes as the menus shut: the prompt after a pick, nowhere when a window opens, else the chip. */
  const after = useRef<"prompt" | "window" | null>(null);
  const projectMenu = useRef<MenuActions | null>(null);
  const machine = snap.machines.find((m) => m.id === target.machine);
  const projects = projectsOn(snap, target.machine);
  const domains = snap.domains.map((d) => ({ ...d, machines: snap.machines.filter((m) => m.domain === d.id) })).filter((d) => d.machines.length > 0);
  // Two projects may share a name: the target names its own by id (a hub's), and so do the rows' keys.
  const current = projectOf(snap, target);
  // After a pick the prompt takes the focus; a window that opens (New Worktree, Import Project) keeps the one it took; after Esc
  // or a click outside, the chip keeps it. (Read when the menus have shut, the submenu's and the menu's one after the
  // other: it is cleared as a menu opens.)
  const finalFocus = () => (after.current === "prompt" ? prompt() : after.current === "window" ? false : undefined);
  const onOpen = () => {
    after.current = null;
  };
  const pick = (next: Target) => {
    after.current = "prompt";
    onTarget(next);
  };
  const openWindow = (open: () => void) => () => {
    after.current = "window";
    open();
  };
  const where = !target.repo
    ? (gone ?? t("detail.folder"))
    : [target.repo, target.fresh ? t("newSession.fresh", { name: target.fresh.name }) : isMain(snap, target) ? null : target.branch].filter(Boolean).join(" · ");

  const device = (m: Snapshot["machines"][number]) => {
    const online = connectionOf(snap, m.id) === "online";
    return (
      <MenuItem
        key={m.id}
        checked={m.id === target.machine}
        disabled={!online}
        icon={Monitor}
        onClick={() => {
          after.current = "prompt";
          onDevice(m.id);
        }}
      >
        <span className="flex min-w-0 items-center gap-tight">
          <MiddleText className="max-w-label" text={m.name} />
          <ResultDot result={online ? "ok" : "offline"} />
          {!online && <span className="sr-only">{t("nav.labelWith", { name: "", state: t("settings.offline") })}</span>}
        </span>
      </MenuItem>
    );
  };

  return (
    <div className="flex min-w-0 items-center gap-tight px-1" data-target-row="">
      <DropMenu
        label={t("detail.machine")}
        className={deviceOnly ? "min-w-0 rounded-item" : "max-w-1/2 shrink-0 rounded-item"}
        finalFocus={finalFocus}
        onOpen={onOpen}
        trigger={<Chip icon={Monitor} text={machine?.name ?? t("detail.machine")} />}
        menu={
          domains.length > 1
            ? domains.map((d) => (
                <MenuGroup key={d.id} label={d.name}>
                  {d.machines.map(device)}
                </MenuGroup>
              ))
            : snap.machines.map(device)
        }
      />
      {!deviceOnly && (
        <DropMenu
          label={t("newSession.projects")}
          className="min-w-0 rounded-item"
          disabled={locked}
          actions={projectMenu}
          finalFocus={finalFocus}
          onOpen={onOpen}
          trigger={<Chip icon={Folder} text={where} muted={locked} missing={!target.repo && gone !== undefined} />}
          menu={
            <ProjectFilter
              snap={snap}
              target={target}
              onPick={(next) => {
                pick(next);
                projectMenu.current?.close();
              }}
            >
              {(openOnHover) => (
                <>
                  {projects.map((p) =>
                    p.git ? (
                      <SubMenu
                        openOnHover={openOnHover}
                        key={p.id ?? p.name}
                        icon={Folder}
                        label={p.name}
                        checked={p === current}
                        onClick={() => {
                          pick(mainTarget(snap, p));
                          projectMenu.current?.close();
                        }}
                        finalFocus={finalFocus}
                        menu={<Checkouts snap={snap} project={p} target={target} onPick={pick} onFresh={onFresh && openWindow(() => onFresh(p))} />}
                      />
                    ) : (
                      <MenuItem key={p.id ?? p.name} icon={Folder} checked={p === current} onClick={() => pick(mainTarget(snap, p))}>
                        {p.name}
                      </MenuItem>
                    ),
                  )}
                  {projects.length > 0 && onImport && <MenuSeparator />}
                  {onImport && (
                    <MenuItem icon={FolderPlus} onClick={openWindow(onImport)}>
                      {t("newSession.importProject")}
                    </MenuItem>
                  )}
                </>
              )}
            </ProjectFilter>
          }
        />
      )}
    </div>
  );
}

/** A git project's second level: its main checkout (by its branch), each worktree (its name, a dot while a session runs there, its branch), “New Worktree…”. */
function Checkouts({ snap, project, target, onPick, onFresh }: { snap: Snapshot; project: Project; target: Target; onPick: (t: Target) => void; onFresh: (() => void) | undefined }) {
  const t = useT();
  return (
    <>
      {checkoutsOf(snap, project).map((c) => (
        <MenuItem
          key={c.path}
          icon={Folder}
          checked={!target.fresh && inProject(project, target) && target.branch === c.branch}
          end={c.main ? undefined : <MiddleText text={c.branch} keep={8} className="max-w-label shrink-0 pl-2 text-text3" />}
          onClick={() => onPick(checkoutTarget(project, c.branch))}
        >
          <span className="flex min-w-0 items-center gap-tight">
            <span className="truncate">{c.main ? c.branch : c.name}</span>
            {c.running && <span ref={syncSpinElement} className="dot shrink-0" data-attention="working" role="img" aria-label={t("newSession.running")} />}
          </span>
        </MenuItem>
      ))}
      {onFresh && (
        <>
          <MenuSeparator />
          <MenuItem icon={Plus} onClick={onFresh}>
            {t("newSession.newWorktree")}
          </MenuItem>
        </>
      )}
    </>
  );
}

/** One chip over the box: its icon, what is chosen (cut in the middle), ⌄. `missing`: what was chosen is gone. */
export function Chip({ icon, text, muted = false, missing = false }: { icon: LucideIcon; text: string; muted?: boolean; missing?: boolean }): ReactNode {
  const tone = missing ? "text-err hover:bg-fill" : muted ? "text-text3" : "text-text2 hover:bg-fill hover:text-text";
  return (
    <span className={`flex h-hit max-w-full min-w-0 items-center gap-tight rounded-item px-1 text-small ${tone}`}>
      <Icon icon={icon} className="size-icon-sm shrink-0" />
      <MiddleText text={text} />
      <Icon icon={ChevronDown} className="size-icon-sm shrink-0 text-text3" />
    </span>
  );
}
