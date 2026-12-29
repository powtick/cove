import { Menu, MessagesSquare, Pause, Plus } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { holdKey } from "../data/tasks-web";
import { Beside } from "../detail/Beside";
import { OpsBanner } from "../detail/OpsBanner";
import { useT } from "../i18n";
import { useDomainsOn } from "../nav/modules";
import type { Task } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { Examples } from "./Examples";
import { askHold, Held, useHeld } from "./Held";
import { openEditor, useTasks } from "./store";
import { TaskEditor } from "./TaskEditor";
import { TaskPage } from "./TaskPage";
import { TaskRow } from "./TaskRow";

/** Automations (modules §2): every one as a line, or one's own page over the list, and next to either the session of a run; there is no sidebar. */
export function TasksPage() {
  const t = useT();
  const open = useStore((s) => s.task);
  const task = useTasks((s) => s.tasks.find((x) => x.id === open));
  return (
    <div className="relative flex h-full min-w-0 flex-1">
      {task ? <TaskPage key={task.id} task={task} /> : <TaskList />}
      <Beside action={({ id, face }) => <IconButton icon={MessagesSquare} label={t("tasks.toSessions")} onClick={() => useStore.getState().openSession(id, face)} />} />
      <TaskEditor />
    </div>
  );
}

function TaskList() {
  const t = useT();
  const domains = useDomainsOn("automations");
  const tasks = useTasks((s) => s.tasks);
  const groups = useMemo(() => domains.map((domain) => ({ domain, tasks: tasks.filter((x) => x.domain === domain.id) })), [domains, tasks]);
  const current = useStore((s) => s.domain);
  // With one domain on the page, what is done to a whole domain stands with the page's name; else with the domain's.
  const [first] = domains;
  const only = domains.length === 1 ? first : undefined;
  const none = groups.every((g) => g.tasks.length === 0);
  return (
    <main aria-label={t("tasks.title")} className="task-page flex h-full min-w-0 flex-1 flex-col bg-canvas">
      <PageHead title={t("tasks.title")}>{only && <DomainActions domain={only.id} empty={none} primary />}</PageHead>
      <div className="task-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="task-column">
          {none && first ? (
            <Examples domain={domains.find((d) => d.id === current)?.id ?? first.id} />
          ) : (
            <div className="task-list">
              {groups.map((g) => (
                <section key={g.domain.id} aria-label={g.domain.name} data-task-domain={g.domain.id}>
                  {!only && (
                    <div className="task-domain">
                      <h2 className="m-0 min-w-0 flex-1 truncate px-1 text-small font-semibold text-text3">{g.domain.name}</h2>
                      <DomainActions domain={g.domain.id} empty={g.tasks.length === 0} />
                    </div>
                  )}
                  <DomainTasks domain={g.domain.id} out={g.domain.hub !== undefined} tasks={g.tasks} />
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

/** The page's name on the column's own edge, clear of the window controls, and what is done from here. */
function PageHead({ title, children }: { title: string; children: ReactNode }) {
  const t = useT();
  const narrow = useStore((s) => s.tier === "narrow");
  return (
    <header className="task-head drag flex h-bar shrink-0 items-center gap-1">
      {narrow && <IconButton icon={Menu} label={t("nav.openRail")} onClick={() => useStore.getState().setRailOpen(true)} />}
      <div className="task-column flex min-w-0 items-center gap-1">
        <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-title text-text">{title}</h1>
        {children}
      </div>
    </header>
  );
}

function DomainActions({ domain, empty, primary = false }: { domain: string; empty: boolean; primary?: boolean }) {
  const t = useT();
  const held = useHeld(domain);
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  return (
    <>
      {!held && !empty && (
        <Button tone="ghost" icon={Pause} disabled={out} onClick={() => askHold(t, domain)}>
          {t("tasks.pauseAll")}
        </Button>
      )}
      <Button tone={primary ? "primary" : "ghost"} icon={Plus} disabled={out} onClick={() => openEditor({ id: null, domain })}>
        {t("tasks.add")}
      </Button>
    </>
  );
}

function DomainTasks({ domain, out, tasks }: { domain: string; out: boolean; tasks: readonly Task[] }) {
  const held = useHeld(domain);
  return (
    <>
      <div className="task-over flex flex-col gap-1">
        <OpsBanner opKey={holdKey(domain)} />
        <Held domain={domain} />
      </div>
      {tasks.length > 0 && (
        <ul className="m-0 list-none rounded-card bg-surface p-0 shadow-raised">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} held={held} out={out} />
          ))}
        </ul>
      )}
    </>
  );
}
