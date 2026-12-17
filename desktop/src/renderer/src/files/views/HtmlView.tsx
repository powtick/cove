import { useEffect, useState } from "react";
import { useT } from "../../i18n";
import { type Neighbor, type StaticPage, staticPage } from "../html";

/**
 * An HTML file as a static page (design/files.md §7): drawn in a frame sandboxed with no permissions at all, from a
 * copy with scripts, handlers, frames, links and network content taken out and its own pictures and styles put in.
 * When something was left out, one line under the bar says so; “Open” shows the page with everything.
 */
export function HtmlView({ text, name, neighbor }: { text: string; name: string; neighbor: Neighbor }) {
  const t = useT();
  const [page, setPage] = useState<StaticPage | null>(null);
  useEffect(() => {
    let alive = true;
    staticPage(text, neighbor).then(
      (got) => alive && setPage(got),
      () => alive && setPage({ html: "", trimmed: true }),
    );
    return () => {
      alive = false;
    };
  }, [text, neighbor]);
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-file-view="html">
      {page?.trimmed && (
        <p role="note" className="m-0 border-b border-hair px-2 pb-1 text-small text-text2" data-page-trimmed="">
          {t("files.pageTrimmed")}
        </p>
      )}
      {page && <iframe title={name} sandbox="" srcDoc={page.html} referrerPolicy="no-referrer" allow="" className="min-h-0 w-full flex-1 border-0" />}
    </div>
  );
}
