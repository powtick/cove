import { useEffect, useState } from "react";
import { useT } from "../../i18n";
import { Button } from "../../ui/Form";
import { type InteractivePage, interactivePage, type Neighbor } from "../html";

import { PreviewFrame } from "./PreviewFrame";

/** The page runs in an opaque frame. No application code or bridge runs there. */
export function HtmlView({ text, name, neighbor, onSource }: { text: string; name: string; neighbor: Neighbor; onSource?: () => void }) {
  const t = useT();
  const [page, setPage] = useState<{ text: string; page: InteractivePage | null } | null>(null);
  useEffect(() => {
    let alive = true;
    interactivePage(text, neighbor).then(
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
      {shown?.page?.skipped && (
        <p role="note" className="m-0 border-b border-hair px-2 pb-1 text-small text-text2" data-resources-skipped="">
          {t("files.resourcesSkipped")}
        </p>
      )}
      {shown?.page && <PreviewFrame title={name} html={shown.page.html} className="min-h-0 w-full flex-1 border-0" />}
    </div>
  );
}
