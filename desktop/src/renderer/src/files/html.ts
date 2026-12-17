import { FILE_LIMITS } from "@design/fixtures/file-kinds.js";
import { type Neighbor, Resources, rawBytes } from "./resources";
import { PAGE_POLICY, policyMeta } from "./sandbox";

export type { Neighbor } from "./resources";

/*
 * An HTML file made static for its preview (design/files.md §7). The text is parsed inert (DOMParser runs no script
 * and loads nothing), then everything that could run, submit, navigate or reach the network is taken out; relative
 * pictures and styles are read through the file page's own operations (`Resources`, within the shared limits) and
 * put back as data. The result goes into a
 * sandboxed frame with `PAGE_POLICY`, so whatever slipped through still can't run or load.
 */

/** Elements that run, embed or redirect: removed with what they hold. */
const DROPPED = "script, noscript, iframe, frame, frameset, object, embed, applet, portal, base, meta[http-equiv], template";

/** Attributes that point somewhere, or say where to go or what to save. */
const URL_ATTRIBUTES = ["src", "href", "xlink:href", "poster", "action", "formaction", "background", "data", "ping", "srcset", "imagesrcset", "lowsrc", "target", "formtarget", "download"];

export interface StaticPage {
  /** The document for the frame's `srcdoc`. */
  html: string;
  /** Something was left out: scripts, network content or links. */
  trimmed: boolean;
  /** Pictures or styles beside it were left out for the limits (too many, too big). */
  skipped: boolean;
}

/** A URL that names a file beside the page (not `http:`, `data:`, `//host`, `#frag` or `javascript:`). */
const isRelative = (url: string) => !!url && !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("//") && !url.startsWith("#");

const isDataPicture = (url: string) => /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i.test(url);

/**
 * The page's reads and what it puts in. A file is read once however often it is named, but every copy put into the
 * page counts toward the shared total (a small file named hundreds of times would otherwise grow the page without
 * bound); what doesn't fit is left out like a missing file.
 */
class Budget {
  readonly resources: Resources;
  trimmed = false;
  #placed = 0;
  #over = false;
  constructor(neighbor: Neighbor) {
    this.resources = new Resources(neighbor, FILE_LIMITS.pageResources);
  }
  /** Something was left out for the limits: too many or too big to read, or too much to put in. */
  get skipped() {
    return this.#over || this.resources.skipped;
  }
  /** `data` if the page's total stays within the limit with it; null (and counted as left out) otherwise. */
  place(data: string): string | null {
    const size = rawBytes(data);
    if (this.#placed + size > FILE_LIMITS.resourceTotalBytes) {
      this.#over = true;
      return null;
    }
    this.#placed += size;
    return data;
  }
  /** A picture as data to put in, or null; only a `data:` picture is ever put in. */
  async picture(url: string): Promise<string | null> {
    const data = await this.resources.get(url, "picture");
    return data && isDataPicture(data) ? this.place(data) : null;
  }
  /** A style sheet's text to put in, or null. */
  async sheet(url: string): Promise<string | null> {
    const text = await this.resources.get(url, "text");
    return text === null ? null : this.place(text);
  }
}

/** Where a style sheet's own `url()` points, as seen from the page: next to the sheet, or (`/…`) from the session folder. */
const fromSheet = (sheet: string, url: string) => {
  if (url.startsWith("/")) return url;
  const path = sheet.split(/[?#]/, 1)[0] ?? "";
  return path.slice(0, path.lastIndexOf("/") + 1) + url;
};

/**
 * Every `url(…)` and `@import` in a style sheet, made local: pictures beside it as data, `#…` (an SVG gradient or
 * filter in the page) as it is, anything else gone. `sheet`: the style sheet's address, for its own relative urls.
 */
async function localCss(css: string, budget: Budget, sheet = ""): Promise<string> {
  let out = css.replace(/@import[^;]*;?/gi, () => {
    budget.trimmed = true;
    return "";
  });
  const urls = [...out.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)];
  for (const match of urls) {
    const url = match[2]?.trim() ?? "";
    let replacement = "none";
    if (isDataPicture(url) || url.startsWith("#")) replacement = match[0];
    else if (isRelative(url)) {
      const data = await budget.picture(fromSheet(sheet, url));
      if (data) replacement = `url("${data}")`;
    }
    if (replacement === "none") budget.trimmed = true;
    out = out.replace(match[0], replacement);
  }
  return out;
}

/** A picture made local: true when it has one (already data, or read from beside the page). */
async function localPicture(el: Element, attr: string, budget: Budget): Promise<boolean> {
  const url = el.getAttribute(attr)?.trim() ?? "";
  if (isDataPicture(url)) return true;
  el.removeAttribute(attr);
  if (!url) return false;
  const data = isRelative(url) ? await budget.picture(url) : null;
  if (data) {
    el.setAttribute(attr, data);
    return true;
  }
  budget.trimmed = true;
  return false;
}

/** Every picture element made local; the ones that kept a picture, with the attribute that holds it. */
async function localPictures(doc: Document, budget: Budget): Promise<Map<Element, string>> {
  const kept = new Map<Element, string>();
  for (const el of doc.querySelectorAll("img, input[type=image], video[poster], image")) {
    const attr = el.localName === "video" ? "poster" : el.localName === "image" ? "href" : "src";
    if (await localPicture(el, attr, budget)) kept.set(el, attr);
    // A picture left out leaves its words, not a broken picture: the alt text in its place, or nothing.
    else if (el.localName === "img") el.replaceWith(el.getAttribute("alt") ?? "");
    else if (el.localName === "image") el.remove();
  }
  return kept;
}

async function localStyleSheet(link: Element, doc: Document, budget: Budget) {
  const href = link.getAttribute("href")?.trim() ?? "";
  const sheet = /(^|\s)stylesheet(\s|$)/i.test(link.getAttribute("rel") ?? "") && isRelative(href) ? await budget.sheet(href) : null;
  if (sheet === null) {
    if (href) budget.trimmed = true;
    link.remove();
    return;
  }
  const style = doc.createElement("style");
  style.textContent = await localCss(sheet, budget, href);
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
  const budget = new Budget(neighbor);
  for (const el of doc.querySelectorAll(DROPPED)) {
    if (el.matches("script, iframe, frame, object, embed, applet, portal")) budget.trimmed = true;
    el.remove();
  }
  for (const link of doc.querySelectorAll("link")) await localStyleSheet(link, doc, budget);
  for (const style of doc.querySelectorAll("style")) style.textContent = await localCss(style.textContent ?? "", budget);
  for (const el of doc.querySelectorAll("[style]")) el.setAttribute("style", await localCss(el.getAttribute("style") ?? "", budget));
  const kept = await localPictures(doc, budget);
  for (const el of doc.querySelectorAll("*")) stripAttributes(el, kept.get(el), budget);
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
  head.insertAdjacentHTML("afterbegin", `${policyMeta(PAGE_POLICY)}<meta name="referrer" content="no-referrer"><style>:root{color-scheme:light;background:Canvas;color:CanvasText}</style>`);
  return { html: `<!doctype html>${doc.documentElement.outerHTML}`, trimmed: budget.trimmed || budget.skipped, skipped: budget.skipped };
}
