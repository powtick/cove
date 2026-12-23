import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../../i18n";
import { type FileLinks, LinksContext } from "../../md/FileLink";
import { Markdown } from "../../md/Markdown";
import { FILE_LIMITS, linkedResource, parentOf } from "../../shared";
import { followLink, relatedFile } from "../links";
import { type Opened, panelOf, setFile } from "../panels";
import { Resources } from "../resources";
import { reachable } from "../store";

/**
 * A Markdown file read as a document (design/files.md §7): the conversation's typesetting, relative links opening
 * from the file's own folder (another document, a line of code, a heading), `#heading` scrolling here, pictures
 * beside it read from the session's device. A link to a heading opens the document there.
 */
export function MarkdownView({ id, file, offline, platform }: { id: string; file: Opened; offline: boolean; platform?: string | undefined }) {
  const t = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const base = parentOf(file.path, platform) ?? panelOf(id)?.root ?? "/";
  const text = useMemo(() => file.text.join("\n"), [file.text]);
  // One budget per version of the document: each picture read once, within the shared limits, from the session
  // folder. What one version left out says so only while that version shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version of the text starts a new budget.
  const resources = useMemo(
    () =>
      new Resources(async (src) => {
        const path = linkedResource(src, panelOf(id)?.root, base, platform);
        return path ? relatedFile(id, path, "picture") : null;
      }, FILE_LIMITS.documentPictures),
    [id, base, platform, text],
  );
  const [skippedFor, setSkippedFor] = useState<Resources | null>(null);
  const skipped = skippedFor === resources;
  const picture = useCallback(
    async (src: string) => {
      const got = await resources.get(src, "picture");
      if (resources.skipped) setSkippedFor(resources);
      return got;
    },
    [resources],
  );
  const links = useMemo<FileLinks>(
    () => ({
      available: !offline && reachable(id),
      platform,
      open: async (link) => {
        if (link.startsWith("#")) {
          setFile(id, { anchor: link.slice(1) });
          return null;
        }
        return followLink(id, link, base);
      },
      picture,
    }),
    [id, base, offline, picture, platform],
  );
  // A heading asked for: scroll to it once it is drawn, then forget it so scrolling stays the reader's.
  useEffect(() => {
    const anchor = file.anchor;
    const box = scroller.current;
    if (!anchor || !box) return;
    const heading = box.querySelector<HTMLElement>(`[data-slug="${CSS.escape(anchor.toLowerCase())}"]`);
    heading?.scrollIntoView({ block: "start" });
    setFile(id, { anchor: undefined });
  }, [file.anchor, id]);
  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto px-3 pt-1 pb-3 select-text" data-file-view="markdown">
      {skipped && (
        <p role="note" className="m-0 pb-1 text-small text-text2" data-pictures-skipped="">
          {t("files.picturesSkipped")}
        </p>
      )}
      <LinksContext.Provider value={links}>
        <Markdown text={text} />
      </LinksContext.Provider>
    </div>
  );
}
