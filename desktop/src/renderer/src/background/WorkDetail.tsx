import { ChevronLeft, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { BackgroundPages, detailRevision, type Line } from "../data/background-pages";
import { live } from "../data/live";
import { readyLinkFor } from "../data/session-actions";
import { useT } from "../i18n";
import { clockTime, describeCron, runTime } from "../shared";
import { useStore } from "../store";
import { AnsiLine } from "../ui/AnsiLine";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { stop } from "./actions";
import { Glyph, mono, Value, WorkError } from "./Item";
import type { Entry, Work } from "./sample";
import { useTail } from "./useTail";

function Command({ item }: { item: Entry }) {
  return item.command ? (
    <pre className="m-0 min-h-row overflow-y-auto rounded-card bg-fill px-2 py-1 font-mono text-code whitespace-pre-wrap wrap-anywhere select-text">$ {item.command}</pre>
  ) : (
    <span className="wrap-anywhere select-text">{item.description}</span>
  );
}

function usePages(work: Work, item: Entry) {
  const { session } = work;
  const { group, id } = item;
  const pages = useMemo(() => {
    const runtime = live;
    return new BackgroundPages(runtime ? () => readyLinkFor(runtime, session) : undefined, id, group === "monitor");
  }, [session, id, group]);
  const page = useZustand(pages.store);
  const revision = detailRevision(work, item);
  useEffect(() => () => pages.close(), [pages]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new source revision invalidates the displayed tail.
  useEffect(() => {
    runDetached("background.read", pages.refresh());
  }, [pages, revision]);
  return { page, pages };
}

type Reader = ReturnType<typeof usePages>;

function ReadFailure({ page, pages }: Reader) {
  const t = useT();
  if (!page.error) return null;
  return (
    <WorkError code={page.error.code} fallback="errors.response">
      <button type="button" className="shrink-0 hover:underline" onClick={() => runDetached("background.retry", pages.retry())}>
        {t("conn.retry")}
      </button>
    </WorkError>
  );
}

function Output({ lines, page, pages, monitor = false }: Reader & { lines: readonly Line[]; monitor?: boolean }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const ref = useTail<HTMLDivElement>(undefined, pages.follow, page.prepended);
  return (
    <div
      data-bg-tail={monitor ? undefined : ""}
      data-bg-events={monitor ? "" : undefined}
      ref={ref}
      className={monitor ? "min-h-0 overflow-y-auto" : "min-h-row overflow-auto font-mono text-code whitespace-pre-wrap text-text2 select-text"}
    >
      <div>
        {page.next !== undefined && (
          <button
            type="button"
            data-bg-more=""
            className="block w-full py-tight font-sans text-small text-text2 hover:underline"
            disabled={!!page.loading || !!page.error}
            onClick={() => runDetached("background.older", pages.older())}
          >
            {t("sidebar.loadMore")}
          </button>
        )}
        {lines.map(({ at, text }, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: entries keep their position from the end across pagination.
          <div key={lines.length - i} className={monitor ? "flex gap-1 py-tight select-text" : undefined}>
            {monitor ? (
              <>
                {at && <time className="shrink-0 text-text3 tabular-nums">{clockTime(at, zone)}</time>}
                <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{text}</span>
              </>
            ) : (
              <AnsiLine line={text || " "} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Task({ item, work }: { item: Entry; work: Work }) {
  const reader = usePages(work, item);
  const fallback = work.sample?.tails[item.id] || item.last_line;
  const lines = reader.page.lines.length ? reader.page.lines : fallback?.split("\n").map((text) => ({ text }));
  return (
    <>
      <Command item={item} />
      {lines && <Output {...reader} lines={lines} />}
      <ReadFailure {...reader} />
      <div className="flex shrink-0 gap-tight">
        <Value item={item} work={work} detail />
      </div>
    </>
  );
}

function Monitor({ item, work }: { item: Entry; work: Work }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const reader = usePages(work, item);
  const events = work.sample?.events[item.id] ?? reader.page.lines;
  const recent = events?.length ? events : item.last_event_text ? [{ at: item.last_event_at, text: item.last_event_text }] : [];
  return (
    <>
      <Command item={item} />
      <Value item={item} work={work} detail />
      <Output {...reader} lines={recent} monitor />
      <ReadFailure {...reader} />
      {item.expires_at && (
        <div className="flex gap-1">
          <span className="text-text3">{t("background.expires")}</span>
          <time>{clockTime(item.expires_at, zone)}</time>
        </div>
      )}
    </>
  );
}

function Schedule({ item }: { item: Entry }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const lang = useStore((s) => s.lang);
  const rule = describeCron(item.cron, zone, t);
  return (
    <>
      <div className="overflow-y-auto rounded-card bg-fill px-2 py-1 text-chat whitespace-pre-wrap wrap-anywhere select-text">{item.prompt}</div>
      <div className="flex flex-wrap gap-1">
        <span className="text-text3">{t("background.repeat")}</span>
        {item.mode === "once" ? t("background.once") : (rule ?? <code className="font-mono select-text">{item.cron}</code>)}
      </div>
      <div className="flex flex-wrap gap-1">
        <span className="text-text3">{t("background.nextRun")}</span>
        <time className="tabular-nums">{item.next_fire_at ? runTime(item.next_fire_at, zone, lang) : "—"}</time>
      </div>
    </>
  );
}

export function WorkDetail({ work, item, back, close }: { work: Work; item: Entry; back: (() => void) | undefined; close: () => void }) {
  const t = useT();
  const stopping = work.stops.has(item.id);
  return (
    <div data-bg-detail={item.id} className="flex min-h-0 flex-col gap-1 px-1 pb-1">
      <header className="flex shrink-0 items-center gap-1">
        {back && (
          <button data-bg-back="" type="button" aria-label={t("detail.back")} onClick={back} className="flex size-hit items-center justify-center rounded-item text-text2 hover:bg-fill">
            <Icon icon={ChevronLeft} />
          </button>
        )}
        <Glyph group={item.group} dot={item.dot} />
        <span className={`min-w-0 flex-1 truncate font-semibold ${mono(item)}`} title={item.displayName}>
          {item.displayName}
        </span>
        <IconButton icon={X} label={t("a11y.close")} onClick={close} />
      </header>
      {item.group === "schedule" ? <Schedule item={item} /> : item.group === "monitor" ? <Monitor work={work} item={item} /> : <Task work={work} item={item} />}
      {(item.group === "monitor" || item.group === "schedule") && item.status === "cancelled" && <span className="text-text3">{t("background.stopped")}</span>}
      {work.canStop(item) && (
        <footer className="flex shrink-0 items-center justify-end gap-1">
          <WorkError code={work.errors.get(item.id)} fallback="errors.cannotStop" />
          <Button onClick={() => stop(work, item.id)} disabled={stopping || work.batch.has(item.id)}>
            {t(stopping ? "background.stopping" : "background.stop")}
          </Button>
        </footer>
      )}
    </div>
  );
}
