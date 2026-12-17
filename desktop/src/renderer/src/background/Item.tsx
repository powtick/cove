import { AlarmClock, Bot, ClipboardList, Eye, FileText, Layers, type LucideIcon, Pencil, Shield, Square, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { backgroundError } from "../data/messages";
import { useClock } from "../detail/WorkingLine";
import { useT } from "../i18n";
import { clockTime, runTimer, type Translate } from "../shared";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { stop } from "./actions";
import { type Entry, type Group, useSampleTime, type Work } from "./sample";

export const symbols = { agent: Bot, task: SquareTerminal, monitor: Eye, schedule: AlarmClock };
const attention = { run: "working", wait: "needs_you", err: "error" };
export const mono = (item: Entry) => (item.command && item.command === item.displayName ? "font-mono" : "");

export function Glyph({ group, dot, icon }: { group?: Group; dot?: Entry["dot"]; icon?: LucideIcon }) {
  const mark = dot && dot !== "run" ? dot : undefined;
  return (
    <span className="work-glyph relative flex shrink-0 text-text2" data-state={mark}>
      <Icon icon={icon ?? (group ? symbols[group] : Layers)} className={icon ? "text-text3" : ""} />
      {mark && <span className="dot absolute" data-bg-dot={mark} data-attention={attention[mark]} aria-hidden="true" />}
    </span>
  );
}

export function cardLabel(t: Translate, item: Entry) {
  const state = item.dot ? t(`state.${attention[item.dot]}`) : t(item.status === "completed" ? "settings.notify.done" : item.status === "cancelled" ? "background.stopped" : "conn.unknown");
  return t("background.a11y.card", { name: item.displayName, state });
}

function Timer({ item, work }: { item: Entry; work: Work }) {
  const now = useSampleTime((time) => (item.status === "running" ? time : null));
  const clock = useClock(item.status === "running");
  if (!item.started_at || !item.status || item.status === "unknown") return null;
  const end = item.ended_at ?? (item.duration_ms === undefined ? (now ?? work.sample?.now ?? clock) : new Date(Date.parse(item.started_at) + item.duration_ms).toISOString());
  return <time className="shrink-0 text-text3 tabular-nums">{runTimer(item.started_at, end)}</time>;
}

function Summary({ request }: { request: NonNullable<Entry["request"]> }) {
  const icon = request.kind === "permission" ? Shield : request.kind === "form" ? ClipboardList : request.kind === "plan_approval" ? FileText : Pencil;
  const text = request.kind === "question" ? request.questions?.[0]?.text : undefined;
  return (
    <span className="flex min-w-0 items-center gap-tight text-text2">
      <Icon icon={icon} className="size-icon-sm" />
      <span className={`truncate ${request.kind === "permission" ? "font-mono" : ""}`}>{text ?? request.prompt}</span>
    </span>
  );
}

export function Value({ item, work, detail = false, card = false }: { item: Entry; work: Work; detail?: boolean; card?: boolean }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  if (work.stops.has(item.id)) return <span className="shrink-0 text-text2">{t("background.stopping")}</span>;
  if (item.request && !detail) return <Summary request={item.request} />;
  const stopped = item.status === "cancelled";
  if (stopped && !detail) return <span className="shrink-0 text-text3">{t("background.stopped")}</span>;
  if (item.group === "monitor") return <span className="shrink-0 text-text3">{t("background.events", { n: item.events ?? 0 })}</span>;
  if (item.group === "schedule") return item.next_fire_at ? <time className="shrink-0 text-text3">{clockTime(item.next_fire_at, zone)}</time> : null;
  return (
    <>
      {card && item.status === "running" && item.current_step && <span className="min-w-0 truncate text-text2">{item.current_step}</span>}
      {stopped ? (
        <span className="shrink-0 text-text3">{t("background.stopped")} ·</span>
      ) : (
        detail && !!item.exit_code && <span className="shrink-0">{t("tool.exit", { code: item.exit_code })} ·</span>
      )}
      <Timer item={item} work={work} />
    </>
  );
}

export function StopButton({ work, item, composer = false }: { work: Work; item: Entry; composer?: boolean }) {
  const t = useT();
  if (!work.canStop(item)) return null;
  const label = t("background.a11y.stopItem", { label: item.displayName });
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-bg-stop={item.id}
      disabled={work.stops.has(item.id) || work.batch.has(item.id)}
      className={`no-drag relative flex shrink-0 items-center justify-center outline-none focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40 ${composer ? "size-send rounded-pill bg-text text-win" : "size-hit rounded-item text-text2 before:absolute before:inset-tight before:rounded-index enabled:hover:text-text enabled:hover:before:bg-fill"}`}
      onClick={() => stop(work, item.id)}
    >
      <Square className="size-icon-sm" fill="currentColor" strokeWidth={0} aria-hidden="true" />
    </button>
  );
}

export function WorkError({ code, fallback, children }: { code?: string | undefined; fallback: string; children?: ReactNode }) {
  const t = useT();
  return (
    <Presence className="error-in min-w-0 max-w-full">
      {code && (
        <div data-stop-error="">
          <InlineError message={backgroundError(t, code, fallback)} detail={code}>
            {children}
          </InlineError>
        </div>
      )}
    </Presence>
  );
}
