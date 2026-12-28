import { ChevronDown, ChevronRight } from "lucide-react";
import { useContext } from "react";
import type { Turn } from "../conversation";
import { useT } from "../i18n";
import { readerOf } from "../state";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { cardLabel, Glyph, mono, symbols, Value } from "./Item";
import { WorkPopup } from "./Popup";
import { type Entry, showAgent, type Work } from "./sample";
import { CurrentWork } from "./state";

export function BackgroundEntry({ work }: { work: Work }) {
  const t = useT();
  const n = work.count;
  return (
    <WorkPopup
      work={work}
      trigger={
        n > 0 ? (
          <button
            type="button"
            data-bg-entry=""
            aria-label={t("background.a11y.entry", { n })}
            className="composer-corner m-(--composer-inset) flex h-hit shrink-0 items-center gap-1 px-1 text-base text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
          >
            <Glyph dot={work.waiting ? "wait" : undefined} />
            {t("background.entry", { n })}
            <Icon icon={ChevronDown} className="size-icon-sm text-text3" />
          </button>
        ) : null
      }
    />
  );
}

function AgentCard({ work, item }: { work: Work; item: Entry }) {
  const t = useT();
  const open = useStore((s) => {
    const reader = readerOf(s, work.session);
    return reader?.kind === "agent" && reader.agent === item.id;
  });
  return (
    <button
      type="button"
      data-agent-card={item.id}
      aria-expanded={open}
      aria-label={cardLabel(t, item)}
      className="agent-card flex min-w-0 items-center gap-1 rounded-card border border-hair px-2 py-1 text-base outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring aria-expanded:bg-sel"
      onClick={() => (open ? useStore.getState().closeReader(work.session) : showAgent(work.session, item.id))}
    >
      <Glyph group="agent" dot={item.dot} />
      <span className="work-name truncate font-semibold text-text" title={item.displayName}>
        {item.displayName}
      </span>
      {item.type && item.type !== item.displayName && <span className="max-w-1/4 shrink-0 truncate text-text3">{item.type}</span>}
      <span className="ml-auto flex min-w-0 items-center justify-end gap-1">
        <Value item={item} work={work} card />
      </span>
      <Icon icon={ChevronRight} className="size-icon-sm text-text3" />
    </button>
  );
}

export function BackgroundStep({ id }: { id: string }) {
  const t = useT();
  const work = useContext(CurrentWork);
  const item = work?.byId.get(id);
  if (!work || !item) return null;
  if (item.group === "agent") return <AgentCard item={item} work={work} />;
  return (
    <WorkPopup
      work={work}
      direct={id}
      trigger={
        <button
          type="button"
          data-bg-tool={item.id}
          aria-description={item.dot === "err" ? t("process.failed") : undefined}
          className="flex h-row items-center gap-1 rounded-item text-left text-base text-text2 outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          <Glyph group={item.group} dot={item.dot} />
          <span className={`min-w-0 truncate ${mono(item)}`}>{item.displayName}</span>
          <Value item={item} work={work} />
          <Icon icon={ChevronRight} className="size-icon-sm text-text3" />
        </button>
      }
    />
  );
}

export function WakeLine({ wake }: { wake: NonNullable<Turn["wake"]> }) {
  const t = useT();
  const work = useContext(CurrentWork);
  const item = wake.source && work?.byId.get(wake.source);
  const style = "flex min-w-0 items-center gap-1 text-left text-small text-text2";
  if (!item || !work)
    return (
      <div className={style} data-prompt="" data-bg-wake="">
        {wake.text}
      </div>
    );
  const text = t(`background.wake.${wake.key}`, { label: item.displayName, name: item.displayName });
  const trigger = (
    <button
      type="button"
      data-bg-wake={item.id}
      data-prompt=""
      className={`${style} rounded-item outline-none hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring`}
      onClick={item.group === "agent" ? () => showAgent(work.session, item.id) : undefined}
    >
      <Icon icon={symbols[item.group]} className="size-icon-sm" />
      <span className={`truncate ${mono(item)}`}>{text}</span>
    </button>
  );
  return item.group === "agent" ? trigger : <WorkPopup work={work} direct={item.id} trigger={trigger} />;
}
