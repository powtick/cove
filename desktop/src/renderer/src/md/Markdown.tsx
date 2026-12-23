import { Check, Copy } from "lucide-react";
import { Children, type ComponentProps, createContext, Fragment, memo, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import type { ThemedToken } from "shiki/core";
import { fadeWhileMore } from "../detail/scroll";
import { Diagram } from "../files/views/Diagram";
import { useT } from "../i18n";
import { codePath, hrefPath, slug } from "../shared";
import { IconButton } from "../ui/IconButton";
import { ImagePreview } from "../ui/ImagePreview";
import { useCopied } from "../ui/useCopied";
import { closeOpen, REMARK_PLUGINS } from "./dialect";
import { FileLink, LinksContext, useSessionPlatform } from "./FileLink";
import { type HastNode, linkTextPaths } from "./plain-paths";

const PlatformContext = createContext<string | undefined>(undefined);

/*
 * The agent's Markdown as the conversation and the reader draw it (foundations §Type “Conversation body”): the
 * typography is app.css `.md`; code blocks, task boxes, tables, file paths and images are drawn here.
 */

/**
 * Numbers the headings h1, h2, … in document order, as `headings()` does, so the contents can jump to them, and
 * gives each GitHub's anchor (`data-slug`), which `#heading` links in a document scroll to.
 */
function anchorHeadings() {
  return (tree: HastNode) => {
    let n = 0;
    const seen = new Map<string, number>();
    const walk = (node: HastNode) => {
      if (node.type === "element" && /^h[1-6]$/.test(node.tagName ?? "")) {
        n += 1;
        node.properties = { ...node.properties, dataHeading: `h${n}`, dataSlug: slug(textOf(node), seen) };
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);
  };
}

const textOf = (node: HastNode): string => node.value ?? (node.children ?? []).map(textOf).join("");

/** A fenced block's language (`language-ts`) and the rest of its info string (a file name). */
function fenceOf(pre: HastNode | undefined): { lang: string; file: string; text: string } {
  const code = pre?.children?.find((c) => c.tagName === "code");
  const classes = code?.properties?.className;
  const lang = Array.isArray(classes)
    ? (classes
        .map(String)
        .find((c) => c.startsWith("language-"))
        ?.slice(9) ?? "")
    : "";
  const meta = code?.data && typeof code.data === "object" && "meta" in code.data ? String(code.data.meta ?? "") : "";
  return { lang, file: meta.trim(), text: code ? textOf(code).replace(/\n$/, "") : "" };
}

function InlineCode({ children }: { children: ReactNode }) {
  const platform = useContext(PlatformContext);
  const text = typeof children === "string" ? children : "";
  const link = codePath(text, platform);
  return link ? (
    <FileLink link={link} code>
      {text}
    </FileLink>
  ) : (
    <code className="md-code">{children}</code>
  );
}

const COMPONENTS: Components = {
  pre: ({ node }) => <Fence node={node} />,
  code: ({ children }) => <InlineCode>{children}</InlineCode>,
  a: ({ node, href, children }) => {
    const path = node?.properties.dataPath;
    return typeof path === "string" ? <FileLink link={path}>{children}</FileLink> : <Anchor href={href}>{children}</Anchor>;
  },
  input: ({ checked }) => <TaskBox done={checked === true} />,
  // A task's words and code beside its box are one run, so they flow and wrap together (not one column each).
  li: ({ className, children }) => {
    if (!className?.includes("task-list-item")) return <li className={className}>{children}</li>;
    const [box, ...rest] = Children.toArray(children);
    return (
      <li className={className}>
        {box}
        <span className="md-task-text">{rest}</span>
      </li>
    );
  },
  table: ({ children }) => (
    <div ref={fadeWhileMore} className="md-table">
      <table>{children}</table>
    </div>
  ),
  img: ({ src, alt }) => <Picture src={typeof src === "string" ? src : undefined} alt={alt ?? ""} />,
};

/** An image the reply carries itself (an agent's chart): the only kind drawn in place. */
const INLINE_IMAGE = /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i;

/**
 * A link: one to a file opens it on the session's device; `#heading` scrolls only inside a document (in the
 * conversation it is plain words); anything else is a web link, opened by the system browser.
 */
function Anchor({ href, children }: { href: string | undefined; children: ReactNode }) {
  const doc = useContext(LinksContext);
  const platform = useContext(PlatformContext);
  const link = href ? hrefPath(href, platform) : null;
  if (link && (!link.startsWith("#") || doc)) return <FileLink link={link}>{children}</FileLink>;
  if (!href || link) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/**
 * A reply, a plan or a message in Markdown. `live`: still arriving, so an open fence is closed and a caret
 * ends it. Memoized: a finished reply's text does not change, so re-rendering the conversation does not
 * parse it again.
 */
export const Markdown = memo(function Markdown({ text, live = false, platform }: { text: string; live?: boolean; platform?: string | undefined }) {
  const doc = useContext(LinksContext);
  const sessionPlatform = useSessionPlatform();
  const devicePlatform = platform ?? doc?.platform ?? sessionPlatform;
  const transform = useCallback(
    (url: string, key: string) => (INLINE_IMAGE.test(url) || ((key === "href" || key === "src") && hrefPath(url, devicePlatform)) ? url : defaultUrlTransform(url)),
    [devicePlatform],
  );
  const rehype = useMemo<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>(() => [anchorHeadings, [linkTextPaths, { platform: devicePlatform, live }]], [devicePlatform, live]);
  return (
    <PlatformContext.Provider value={devicePlatform}>
      <div className="md" data-live={live || undefined}>
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehype} components={COMPONENTS} urlTransform={transform}>
          {live ? closeOpen(text) : text}
        </ReactMarkdown>
      </div>
    </PlatformContext.Provider>
  );
});

/** A fenced block: code, or in a document a Mermaid fence drawn as its diagram (design/files.md §7). */
function Fence({ node }: { node: HastNode | undefined }) {
  const doc = useContext(LinksContext);
  const { lang, file, text } = fenceOf(node);
  if (doc && lang === "mermaid") return <Diagram source={text} title={lang} />;
  return <CodeBlock lang={lang} file={file} text={text} />;
}

/** A text's colored lines (null: shiki does not know the language), and which text and language they are of. */
interface Highlighted {
  text: string;
  lang: string;
  tokens: ThemedToken[][] | null;
}

/**
 * Colors arrive once the grammar has loaded; until then (and for languages shiki does not know) the code is
 * plain. While a reply streams in, the colors already there stay and what arrived since follows plain; one
 * pass runs at a time, on the latest text, so a long block is not tokenized again for every chunk and does
 * not flash back to plain in between.
 */
function useHighlight(text: string, lang: string): Highlighted | null {
  const [done, setDone] = useState<Highlighted | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!lang || busy || (done?.text === text && done.lang === lang)) return;
    setBusy(true);
    const finish = (tokens: ThemedToken[][] | null) => {
      if (!alive.current) return;
      setDone({ text, lang, tokens });
      setBusy(false);
    };
    import("./highlight")
      .then(({ highlight }) => highlight(text, lang))
      .then(finish)
      .catch(() => finish(null));
  }, [text, lang, busy, done]);
  return done;
}

/** The colored lines of what was highlighted, then whatever arrived after it, plain. */
function coloredLines(text: string, lang: string, done: Highlighted | null): ReactNode {
  const tokens = done?.tokens;
  if (!tokens || done.lang !== lang || !text.startsWith(done.text)) return text;
  return (
    <>
      {tokens.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines of a fixed text.
        <Fragment key={i}>
          {line.map((tok, j) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: tokens of a fixed line.
            <span key={j} style={{ color: tok.color }}>
              {tok.content}
            </span>
          ))}
          {i < tokens.length - 1 ? "\n" : ""}
        </Fragment>
      ))}
      {text.slice(done.text.length)}
    </>
  );
}

/**
 * A code block: a head row with the language (and file) on the left and copy on the right — copy alone
 * when no language is named — then the code, unwrapped, the right edge fading while there is more.
 */
function CodeBlock({ lang, file, text }: { lang: string; file?: string | undefined; text: string }) {
  const t = useT();
  const [copied, copy] = useCopied("copy_code");
  const done = useHighlight(text, lang);
  const lines = coloredLines(text, lang, done);
  // Marked until this text's colors are in (or it is known there are none), so a screenshot waits for them.
  const pending = lang !== "" && (done?.text !== text || done.lang !== lang);
  return (
    <div className="code-block flex flex-col overflow-hidden rounded-card bg-fill inset-ring inset-ring-hair2" data-lang={lang || undefined} data-highlighting={pending || undefined}>
      <div className="code-head flex h-code-head items-center gap-1 pr-tight pl-2 text-caption text-text3 [&>button]:rounded-row">
        <span className="min-w-0 flex-1 truncate">{[lang, file].filter(Boolean).join(" · ")}</span>
        <IconButton icon={copied ? Check : Copy} label={t("history.copy")} small onClick={() => copy(text)} />
      </div>
      <pre ref={fadeWhileMore} className="code-scroll m-0 overflow-x-auto px-2 pb-code-x font-mono text-code text-text select-text">
        <code>{lines}</code>
      </pre>
    </div>
  );
}

/** A task list's box: read-only; a done one is checked (`accent`), its text is not struck through. */
function TaskBox({ done }: { done: boolean }) {
  return <input type="checkbox" className="md-task" checked={done} readOnly disabled />;
}

/**
 * An image in a reply: inline data is a thumbnail that opens the full image. One on the session's device is a link
 * to its file. One on the web is only a link (its words, else its address): what an agent writes is not to be
 * trusted, and loading it by itself would send whatever its address carries to whoever serves it.
 */
function Picture({ src, alt }: { src: string | undefined; alt: string }) {
  const doc = useContext(LinksContext);
  const platform = useContext(PlatformContext);
  const file = src && !INLINE_IMAGE.test(src) ? hrefPath(src, platform) : null;
  if (src && file && !file.startsWith("#") && doc?.picture) return <DocPicture src={src} link={file} alt={alt} load={doc.picture} />;
  if (file && !file.startsWith("#")) return <FileLink link={file}>{alt || src}</FileLink>;
  if (src && !INLINE_IMAGE.test(src)) {
    return (
      <a href={src} target="_blank" rel="noreferrer">
        {alt || src}
      </a>
    );
  }
  return <ImagePreview name={alt} url={src} failed={!src} thumbnail={<img src={src} alt={alt} className="md-thumb" />} />;
}

/**
 * A picture beside a document, read from the session's device through the file page (never the network): shown
 * at its own size up to the column's width, tapped to view large. One that can't be read stays a link to its file.
 */
function DocPicture({ src, link, alt, load }: { src: string; link: string; alt: string; load: (src: string) => Promise<string | null> }) {
  const [got, setGot] = useState<{ src: string; url: string | null } | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    load(src).then(
      (url) => alive && setGot({ src, url }),
      () => alive && setGot({ src, url: null }),
    );
    return () => {
      alive = false;
    };
  }, [src, load]);
  // Another picture never shows the last one's while it loads.
  const url = got?.src === src ? got.url : undefined;
  if (url === null) return <FileLink link={link}>{alt || link}</FileLink>;
  if (url === undefined) return <span className="md-doc-picture" data-loading="" aria-label={alt} role="img" />;
  return <ImagePreview name={alt || link} url={url} failed={false} thumbnail={<img src={url} alt={alt} className="md-doc-picture" />} />;
}
