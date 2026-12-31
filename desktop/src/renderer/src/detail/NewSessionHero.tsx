import { useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { type Agent, aroundSlot, hasChat } from "../shared";
import { Hint } from "../ui/Hint";

/**
 * The middle of the new-session page (components §11), over the row that says where and the box: the
 * agent's mark, large and grey (the shell's is the terminal), and the question naming the folder (none
 * while there is no folder). The folder's name, a dashed line under it, tells on hover or keyboard focus which
 * device and path it is; it is not a menu (where it goes is picked in the row over the box). Where the
 * window leaves no room, it is not drawn.
 */
export function NewSessionHero({ agent, project, where }: { agent: Agent; project: string; where: string }) {
  const t = useT();
  const room = useRef<HTMLDivElement>(null);
  const [cramped, setCramped] = useState(false);
  useLayoutEffect(() => {
    const el = room.current;
    const hero = el?.firstElementChild;
    if (!el || !(hero instanceof HTMLElement)) return;
    const fit = () => setCramped(hero.offsetHeight > el.clientHeight);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    watch.observe(hero);
    return () => watch.disconnect();
  }, []);
  const [before, name, after] = aroundSlot(t, hasChat(agent) ? "newSession.ask" : "newSession.askTerminal", "project", project);
  return (
    <div ref={room} className="flex min-h-0 w-full flex-1 items-center justify-center overflow-clip">
      <div data-hero={agent} data-cramped={cramped ? "" : undefined} className="flex min-w-0 max-w-content flex-col items-center gap-2 text-center data-cramped:invisible">
        <span className="flex size-mark-hero text-text3">
          <Logo agent={agent} mono />
        </span>
        {project && (
          <p className="max-w-full wrap-anywhere text-title font-medium text-text">
            {before}
            <Hint hint={where} className="border-text3 border-b border-dashed">
              {name}
            </Hint>
            {after}
          </p>
        )}
      </div>
    </div>
  );
}
