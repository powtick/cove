import { ChevronLeft, List, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useT } from "../i18n";
import { tableOfContents } from "../md/dialect";
import { Markdown } from "../md/Markdown";
import { LightsSpacer } from "../nav/lights";
import { type Reader as ReaderState, useStore } from "../store";
import { latestPlan, type Transcript } from "../transcript";
import { DropMenu, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { PanelEdge, usePanelWidth } from "../ui/PanelEdge";

/**
 * The reader (components §8 plan approval): a plan's full text. Docked on a wide
 * window it is a panel right of the conversation with × to close, as wide as the file panel and dragged the
 * same way (files.md §1; `room`: the detail area's width); otherwise it takes the whole detail area, its bar
 * included, and ‹ goes back to the conversation; a plan waiting for approval then has the same options at
 * the bottom (`footer`), as on the phone. A plan has its contents at the top.
 */
export function Reader({
  reader,
  transcript,
  docked,
  room = 0,
  footer,
}: {
  reader: Extract<ReaderState, { kind: "plan" }>;
  transcript: Transcript;
  docked: boolean;
  room?: number;
  footer?: ReactNode;
}) {
  const closeReader = useStore((s) => s.closeReader);
  const width = usePanelWidth(room);
  const scrollRef = useRef<HTMLDivElement>(null);
  const plan = latestPlan(transcript);
  const toc = plan ? tableOfContents(plan.markdown) : [];
  const jump = (id: string) => scrollRef.current?.querySelector(`[data-heading="${id}"]`)?.scrollIntoView({ block: "start" });
  const anchor = reader.anchor;
  // biome-ignore lint/correctness/useExhaustiveDependencies: jump when asked to open at a heading
  useEffect(() => {
    if (anchor) jump(anchor);
    else scrollRef.current?.scrollTo({ top: 0 });
  }, [anchor]);
  const title = plan?.title ?? "";
  return (
    <section aria-label={title} style={docked ? { width } : undefined} className={`relative flex min-h-0 min-w-0 flex-col ${docked ? "shrink-0 border-l border-hair bg-win" : "flex-1"}`}>
      {docked && <PanelEdge room={room} />}
      <ReaderBar title={title} docked={docked} toc={toc} onJump={jump} onClose={() => closeReader(reader.id)} />
      <div ref={scrollRef} className="conversation-scroll min-h-0 flex-1 overflow-y-auto">
        {plan && (
          <article className="mx-auto max-w-content px-3 pt-1 pb-6">
            <Markdown text={plan.markdown} />
          </article>
        )}
      </div>
      {footer}
    </section>
  );
}

/**
 * The reader's own bar: docked it is part of the window's chrome with × at the end; taking the whole
 * detail area it carries the window buttons and ‹ back to the conversation. A plan with headings
 * offers its contents.
 */
function ReaderBar({ title, docked, toc, onJump, onClose }: { title: string; docked: boolean; toc: { id: string; level: number; text: string }[]; onJump: (id: string) => void; onClose: () => void }) {
  const t = useT();
  return (
    <header className={`flex h-bar shrink-0 items-center gap-1 px-2 ${docked ? "" : "drag"}`}>
      {!docked && <LightsSpacer />}
      {!docked && <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={onClose} />}
      <span className="min-w-0 flex-1 truncate text-small font-medium text-text">{title}</span>
      {toc.length > 0 && (
        <DropMenu
          label={t("detail.toc")}
          align="end"
          className="rounded-item"
          trigger={
            <span className="flex size-hit items-center justify-center rounded-item text-text2 hover:bg-fill hover:text-text">
              <Icon icon={List} />
            </span>
          }
          menu={toc.map((h) => (
            <MenuItem key={h.id} onClick={() => onJump(h.id)}>
              <span className={h.level > 2 ? (h.level > 3 ? "pl-4 text-text2" : "pl-2") : "font-medium"}>{h.text}</span>
            </MenuItem>
          ))}
        />
      )}
      {docked && <IconButton icon={X} label={t("detail.closeReader")} onClick={onClose} />}
    </header>
  );
}
