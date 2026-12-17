import { useCallback, useEffect, useMemo, useRef } from "react";
import { type FileLinks, LinksContext } from "../../md/FileLink";
import { Markdown } from "../../md/Markdown";
import { linkedFile, parentOf } from "../../shared";
import { type Opened, setFile } from "../panels";
import { openLink, reachable, relatedFile } from "../store";

/**
 * A Markdown file read as a document (design/files.md §7): the conversation's typesetting, relative links opening
 * from the file's own folder (another document, a line of code, a heading), `#heading` scrolling here, pictures
 * beside it read from the session's device. A link to a heading opens the document there.
 */
export function MarkdownView({ id, file, offline }: { id: string; file: Opened; offline: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const base = parentOf(file.path) ?? "/";
  const text = useMemo(() => file.text.join("\n"), [file.text]);
  const picture = useCallback(
    async (src: string) => {
      const target = linkedFile(src, base, undefined, base);
      return target?.path ? relatedFile(id, target.path, "picture") : null;
    },
    [id, base],
  );
  const links = useMemo<FileLinks>(
    () => ({
      available: !offline && reachable(id),
      open: async (link) => {
        if (link.startsWith("#")) {
          setFile(id, { anchor: link.slice(1) });
          return true;
        }
        return openLink(id, link, base);
      },
      picture,
    }),
    [id, base, offline, picture],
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
      <LinksContext.Provider value={links}>
        <Markdown text={text} />
      </LinksContext.Provider>
    </div>
  );
}
