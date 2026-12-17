import { useEffect, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui/Form";
import { type Neighbor, type StaticPage, staticPage } from "../html";

/**
 * An HTML file as a static page (design/files.md §7): drawn in a frame sandboxed with no permissions at all, from a
 * copy with scripts, handlers, frames, links and network content taken out and its own pictures and styles put in.
 * When something was left out, one line under the bar says so; “Open” shows the page with everything. A page that
 * can't be made static at all says so and offers its source. Another page never shows the last one's copy.
 */
export function HtmlView({ text, name, neighbor, onSource }: { text: string; name: string; neighbor: Neighbor; onSource?: () => void }) {
  const t = useT();
  const [page, setPage] = useState<{ text: string; page: StaticPage | null } | null>(null);
  useEffect(() => {
    let alive = true;
    staticPage(text, neighbor).then(
      (got) => alive && setPage({ text, page: got }),
      () => alive && setPage({ text, page: null }),
    );
    return () => {
      alive = false;
    };
  }, [text, neighbor]);
  const shown = page?.text === text ? page : null;
  if (shown && !shown.page)
    return (
      <div className="flex flex-col items-start gap-1 px-3 py-2" data-file-view="html" data-page="failed">
        <span role="alert" className="text-small text-text">
          {t("files.pageFailed")}
        </span>
        {onSource && <Button onClick={onSource}>{t("files.showSource")}</Button>}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-file-view="html">
      {shown?.page?.trimmed && (
        <p role="note" className="m-0 border-b border-hair px-2 pb-1 text-small text-text2" data-page-trimmed="">
          {t("files.pageTrimmed")}
          {shown.page.skipped && ` ${t("files.resourcesSkipped")}`}
        </p>
      )}
      {shown?.page && <iframe title={name} sandbox="" srcDoc={shown.page.html} referrerPolicy="no-referrer" allow="" className="min-h-0 w-full flex-1 border-0" />}
    </div>
  );
}
