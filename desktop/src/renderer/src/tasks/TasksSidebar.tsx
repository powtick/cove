import { Pause, Plus } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { holdKey } from "../data/tasks-web";
import { OpsBanner } from "../detail/OpsBanner";
import { edgeFades } from "../detail/scroll";
import { useT } from "../i18n";
import { DomainMark } from "../marks/DomainMark";
import { NavRow } from "../nav/NavRow";
import { isUsable } from "../shared";
import { SidebarHead, type SidebarVariant } from "../sidebar/SidebarHead";
import { useStore } from "../store";
import { ContextMenu } from "../ui/ContextMenu";
import { IconButton } from "../ui/IconButton";
import { Examples } from "./Examples";
import { askHold, Held, useHeld } from "./Held";
import { startTask, useTasks } from "./store";
import { TaskMenu } from "./TaskMenu";
import { TaskRow } from "./TaskRow";
import { useCurrentTask, useTaskGroups } from "./use-tasks";

type Group = ReturnType<typeof useTaskGroups>[number];

/**
 * The automations sidebar (modules §2): “New Automation”, in the domain the window works in, then every automation of
 * the shown domains, each domain's under its own name when there are several. One context menu serves the rows; ↑ ↓ go
 * through them.
 */
export function TasksSidebar({ variant }: { variant: SidebarVariant }) {
  const t = useT();
  const groups = useTaskGroups();
  const working = useStore((s) => s.domain);
  const start = useStore((s) => s.newTask);
  const opened = useStore((s) => s.task) ?? undefined;
  const first = useCurrentTask()?.id;
  // Alone in the window, the list has nothing open yet until a row is pressed.
  const current = variant === "page" ? opened : start ? undefined : first;
  const [menuAt, setMenuAt] = useState<string>();
  const asked = useTasks((s) => s.tasks.find((x) => x.id === menuAt));
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => edgeFades(area.current), []);
  useEffect(() => {
    if (variant === "overlay") area.current?.querySelector<HTMLElement>("[data-row][aria-current]")?.focus({ preventScroll: true });
  }, [variant]);
  useLayoutEffect(() => {
    if (current) area.current?.querySelector(`[data-task-row="${CSS.escape(current)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const to = (groups.find((g) => g.domain.id === working) ?? groups[0])?.domain;
  const [only] = groups.length === 1 ? groups : [];
  const none = groups.every((g) => g.tasks.length === 0);
  return (
    <>
      <SidebarHead variant={variant}>
        <h1 className="m-0 flex h-hit min-w-0 flex-1 items-center truncate px-1 text-title text-text">{t("tasks.title")}</h1>
        {only && <PauseAll group={only} />}
      </SidebarHead>
      <div className="flex shrink-0 flex-col pb-1">
        <NavRow icon={Plus} label={t("tasks.new")} selected={start !== null && variant !== "page"} onClick={() => to && startTask({ domain: to.id })} />
      </div>
      <ContextMenu
        className="flex min-h-0 flex-1 flex-col"
        canOpen={(target) => {
          const at = target?.closest<HTMLElement>("[data-task-row]")?.dataset.taskRow;
          if (at !== undefined) setMenuAt(at);
          return at !== undefined;
        }}
        menu={asked && <TaskMenu task={asked} />}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the rows are buttons; the arrow keys only move the focus among them. */}
        <div ref={area} onKeyDown={(e) => walk(e, area.current)} className="tree-scroll flex min-h-0 flex-1 flex-col overflow-y-auto pb-1">
          {none && variant === "page" && to ? (
            <div className="px-2">
              <Examples domain={to.id} />
            </div>
          ) : (
            groups.map((group) => <DomainTasks key={group.domain.id} group={group} named={only === undefined} current={current} />)
          )}
        </div>
      </ContextMenu>
    </>
  );
}

/** A domain's automations; `named`: under its logo and name, with “New” and “Pause All” there under the pointer. */
function DomainTasks({ group, named, current }: { group: Group; named: boolean; current: string | undefined }) {
  const t = useT();
  const { domain, tasks } = group;
  const held = useHeld(domain.id);
  const out = useStore((s) => !isUsable(s.snap, domain.id));
  return (
    <section aria-label={domain.name} data-task-domain={domain.id} className="flex flex-col not-first:pt-1">
      {named && (
        <div className="task-domain group/row relative mx-1 flex h-row shrink-0 items-center gap-1 px-1 text-caption text-text2">
          <span className="flex w-icon shrink-0 items-center justify-center">
            <DomainMark domain={domain} className="size-mark" />
          </span>
          <h2 className="m-0 min-w-0 flex-1 truncate text-caption font-normal">{domain.name}</h2>
          <span className="task-domain-acts flex">
            <PauseAll group={group} />
            <IconButton icon={Plus} label={t("tasks.add")} small disabled={out} onClick={() => startTask({ domain: domain.id })} />
          </span>
        </div>
      )}
      <div className="flex flex-col gap-1 px-1 not-empty:pb-1">
        <OpsBanner opKey={holdKey(domain.id)} />
        <Held domain={domain.id} />
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: rows with buttons and menus of their own; a <ul> brings nothing but its marker. */}
      <div role="list" aria-label={domain.name}>
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} held={held} selected={task.id === current} />
        ))}
      </div>
    </section>
  );
}

/** Holds every automation of the domain; there is nothing to hold with none, or while they are held. */
function PauseAll({ group: { domain, tasks } }: { group: Group }) {
  const t = useT();
  const held = useHeld(domain.id);
  const out = useStore((s) => !isUsable(s.snap, domain.id));
  return !held && tasks.length > 0 && <IconButton icon={Pause} label={t("tasks.pauseAll")} small disabled={out} onClick={() => askHold(t, domain.id)} />;
}

/** ↑ and ↓ go to the row above and below. */
function walk(e: KeyboardEvent, area: HTMLElement | null) {
  if (!(e.target instanceof HTMLElement) || !e.target.matches("[data-row]") || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  const rows = [...(area?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  const next = rows[rows.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}
