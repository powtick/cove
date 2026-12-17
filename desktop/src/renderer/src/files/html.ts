import { PAGE_POLICY, policyMeta } from "./sandbox";

/*
 * An HTML file made static for its preview (design/files.md §7). The text is parsed inert (DOMParser runs no script
 * and loads nothing), then everything that could run, submit, navigate or reach the network is taken out; relative
 * pictures and styles are read through the file page's own operations and put back as data. The result goes into a
 * sandboxed frame with `PAGE_POLICY`, so whatever slipped through still can't run or load.
 */

/** How many pictures and style sheets one page may pull in from beside it. */
const MAX_RESOURCES = 60;

/** Elements that run, embed or redirect: removed with what they hold. */
const DROPPED = "script, noscript, iframe, frame, frameset, object, embed, applet, portal, base, meta[http-equiv], template";

/** Attributes that point somewhere, or say where to go or what to save. */
const URL_ATTRIBUTES = ["src", "href", "xlink:href", "poster", "action", "formaction", "background", "data", "ping", "srcset", "imagesrcset", "lowsrc", "target", "formtarget", "download"];

/**
 * Reads a file beside the page, by a relative URL: a style sheet as text, a picture as a data URL; null when it is
 * not there, is out of reach, or (an attachment) there is no folder to look in.
 */
export type Neighbor = (url: string, as: "text" | "picture") => Promise<string | null>;

export interface StaticPage {
  /** The document for the frame's `srcdoc`. */
  html: string;
  /** Something was left out: scripts, network content or links. */
  trimmed: boolean;
}

/** A URL that names a file beside the page (not `http:`, `data:`, `//host`, `#frag` or `javascript:`). */
const isRelative = (url: string) => !!url && !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("//") && !url.startsWith("#");

const isDataPicture = (url: string) => /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i.test(url);

class Budget {
  #left = MAX_RESOURCES;
  trimmed = false;
  take(): boolean {
    if (this.#left <= 0) return false;
    this.#left -= 1;
    return true;
  }
}

/** Every `url(…)` and `@import` in a style sheet, made local: relative pictures as data, anything else gone. */
async function localCss(css: string, neighbor: Neighbor, budget: Budget): Promise<string> {
  let out = css.replace(/@import[^;]*;?/gi, () => {
    budget.trimmed = true;
    return "";
  });
  const urls = [...out.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)];
  for (const match of urls) {
    const url = match[2]?.trim() ?? "";
    let replacement = "none";
    if (isDataPicture(url)) replacement = match[0];
    else if (isRelative(url) && budget.take()) {
      const data = await neighbor(url, "picture");
      if (data) replacement = `url("${data}")`;
    }
    if (replacement === "none") budget.trimmed = true;
    out = out.replace(match[0], replacement);
  }
  return out;
}

/** A picture made local: true when it has one (already data, or read from beside the page). */
async function localPicture(el: Element, attr: string, neighbor: Neighbor, budget: Budget): Promise<boolean> {
  const url = el.getAttribute(attr)?.trim() ?? "";
  if (isDataPicture(url)) return true;
  el.removeAttribute(attr);
  if (!url) return false;
  const data = isRelative(url) && budget.take() ? await neighbor(url, "picture") : null;
  if (data) {
    el.setAttribute(attr, data);
    return true;
  }
  budget.trimmed = true;
  return false;
}

/** Every picture element made local; the ones that kept a picture, with the attribute that holds it. */
async function localPictures(doc: Document, neighbor: Neighbor, budget: Budget): Promise<Map<Element, string>> {
  const kept = new Map<Element, string>();
  for (const el of doc.querySelectorAll("img, input[type=image], video[poster], image")) {
    const attr = el.localName === "video" ? "poster" : el.localName === "image" ? "href" : "src";
    if (await localPicture(el, attr, neighbor, budget)) kept.set(el, attr);
    // A picture left out leaves its words, not a broken picture: the alt text in its place, or nothing.
    else if (el.localName === "img") el.replaceWith(el.getAttribute("alt") ?? "");
    else if (el.localName === "image") el.remove();
  }
  return kept;
}

async function localStyleSheet(link: Element, doc: Document, neighbor: Neighbor, budget: Budget) {
  const href = link.getAttribute("href")?.trim() ?? "";
  const sheet = /(^|\s)stylesheet(\s|$)/i.test(link.getAttribute("rel") ?? "") && isRelative(href) && budget.take() ? await neighbor(href, "text") : null;
  if (sheet === null) {
    if (href) budget.trimmed = true;
    link.remove();
    return;
  }
  // A sheet's own urls are relative to the sheet: rewrite them as seen from the page.
  const folder = href.includes("/") ? href.slice(0, href.lastIndexOf("/") + 1) : "";
  const style = doc.createElement("style");
  style.textContent = await localCss(sheet, (url, as) => neighbor(isRelative(url) ? folder + url : url, as), budget);
  link.replaceWith(style);
}

/** Every attribute that runs or points somewhere, gone, except a picture already made local (`keep`). */
function stripAttributes(el: Element, keep: string | undefined, budget: Budget) {
  for (const { name, value } of [...el.attributes]) {
    const lower = name.toLowerCase();
    const local = lower === keep || (lower === "href" && value.startsWith("#") && el.localName === "use");
    if (local || !(lower.startsWith("on") || URL_ATTRIBUTES.includes(lower))) continue;
    el.removeAttribute(name);
    if (value.trim()) budget.trimmed = true;
  }
}

/**
 * The page as a static document: no scripts, no handlers, no frames, no forms that go anywhere, no links that lead
 * anywhere, no requests; pictures and styles beside it in as data (`neighbor` decides what it may read).
 */
export async function staticPage(html: string, neighbor: Neighbor): Promise<StaticPage> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const budget = new Budget();
  for (const el of doc.querySelectorAll(DROPPED)) {
    if (el.matches("script, iframe, frame, object, embed, applet, portal")) budget.trimmed = true;
    el.remove();
  }
  for (const link of doc.querySelectorAll("link")) await localStyleSheet(link, doc, neighbor, budget);
  for (const style of doc.querySelectorAll("style")) style.textContent = await localCss(style.textContent ?? "", neighbor, budget);
  for (const el of doc.querySelectorAll("[style]")) el.setAttribute("style", await localCss(el.getAttribute("style") ?? "", neighbor, budget));
  const kept = await localPictures(doc, neighbor, budget);
  for (const el of doc.querySelectorAll("*")) stripAttributes(el, kept.get(el), budget);
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
  head.insertAdjacentHTML("afterbegin", `${policyMeta(PAGE_POLICY)}<meta name="referrer" content="no-referrer"><style>:root{color-scheme:light;background:Canvas;color:CanvasText}</style>`);
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, trimmed: budget.trimmed };
}
