import { ChevronDown, ChevronUp, ListChecks } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { StepChecklist as StepChecklistData } from "../conversation";
import { useT } from "../i18n";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { TodoStatusIcon, todoStatusKey } from "./TodoStatus";

const SHORT_VIEWPORT_HEIGHT = 560;

function useShortViewport(): boolean {
  const [short, setShort] = useState(() => (typeof window === "undefined" ? false : window.innerHeight < SHORT_VIEWPORT_HEIGHT));
  useEffect(() => {
    const onResize = () => setShort(window.innerHeight < SHORT_VIEWPORT_HEIGHT);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return short;
}

/**
 * Docked step checklist above the composer (components §7):
 * - Single latest snapshot, independent of timeline scroll and plan approval.
 * - Expanded by default while steps are active; toggles cleanly to a single compact bar showing the active step.
 * - Auto-compacts on short viewports or while a blocking card is up unless the user explicitly overrides.
 * - Never touches or resets the composer draft.
 */
export function StepChecklist({ checklist, hasCard }: { checklist: StepChecklistData | undefined; hasCard: boolean }) {
  const t = useT();
  const listId = useId();
  const short = useShortViewport();
  const [override, setOverride] = useState<{ scope: string; expanded: boolean } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const activeItemRef = useRef<HTMLLIElement>(null);

  const scope = checklist ? (checklist.turnId ?? "active") : "";
  const activeOverride = override && override.scope === scope ? override.expanded : null;
  const expanded = activeOverride ?? !(short || hasCard);
  const compact = !expanded;

  // Reset user override once the checklist clears so the next turn starts in its default state.
  useEffect(() => {
    if (!checklist) setOverride(null);
  }, [checklist]);

  // Keep the active step visible inside the bounded list as execution advances.
  const currentIndex = checklist?.currentIndex ?? -1;
  useEffect(() => {
    if (!expanded || currentIndex < 0) return;
    activeItemRef.current?.scrollIntoView({ block: "nearest" });
  }, [expanded, currentIndex]);

  useEffect(() => {
    const node = sectionRef.current;
    if (!node || !expanded || !checklist) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOverride({ scope, expanded: false });
      toggleRef.current?.focus({ preventScroll: true });
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, [expanded, checklist, scope]);

  if (!checklist) return null;

  const toggle = () => setOverride({ scope, expanded: !expanded });
  const heading = expanded ? t("steps.title") : checklist.currentTitle;
  const counter = expanded ? t("steps.doneCount", { done: checklist.completed, total: checklist.total }) : t("steps.stepOf", { current: checklist.currentIndex + 1, total: checklist.total });
  const toggleAction = expanded ? t("steps.collapse") : t("steps.expand");

  return (
    <section
      ref={sectionRef}
      aria-label={t("steps.title")}
      data-step-checklist=""
      data-compact={compact ? "" : undefined}
      className="step-checklist flex shrink-0 flex-col overflow-hidden rounded-ask bg-surface shadow-dock-pair"
    >
      <button
        ref={toggleRef}
        type="button"
        data-step-checklist-toggle=""
        aria-expanded={expanded}
        aria-controls={listId}
        aria-label={`${toggleAction} · ${checklist.currentTitle}`}
        onClick={toggle}
        className="flex min-h-hit w-full items-center gap-1 px-2 py-tight text-left text-base text-text outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={ListChecks} className="shrink-0 text-text2" />
        <span className="min-w-0 flex-1 truncate font-semibold">{heading}</span>
        <span className="shrink-0 text-caption text-text2 tabular-nums">{counter}</span>
        <Icon icon={expanded ? ChevronDown : ChevronUp} className="size-icon-sm shrink-0 text-text3" />
      </button>
      <Presence className="step-detail">
        {expanded && (
          <ol id={listId} className="step-checklist-list m-0 mx-2 list-none border-t border-hair py-tight pl-0">
            {checklist.entries.map((entry, index) => {
              const st = todoStatusKey(entry.status);
              const isCurrent = index === checklist.currentIndex;
              const textClass = st === "in_progress" ? "font-semibold text-text" : st === "failed" ? "text-err" : st === "completed" ? "text-text2" : "text-text3";
              return (
                <li
                  key={entry.id ?? `${index}-${entry.text}`}
                  ref={isCurrent ? activeItemRef : undefined}
                  aria-current={isCurrent ? "step" : undefined}
                  data-step-item={st}
                  className="flex min-h-row items-center gap-1 py-tight text-base"
                >
                  <TodoStatusIcon status={st} />
                  <span className={`min-w-0 flex-1 truncate ${textClass}`}>{entry.text}</span>
                  <span className={`shrink-0 text-caption ${st === "in_progress" ? "font-medium text-text" : st === "failed" ? "text-err" : "text-text3"}`}>{t(`steps.status.${st}`)}</span>
                </li>
              );
            })}
          </ol>
        )}
      </Presence>
    </section>
  );
}
