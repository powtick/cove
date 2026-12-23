import { FILE_LIMITS } from "@design/fixtures/file-kinds.js";
import { type Neighbor, Resources, rawBytes } from "./resources";
import { PAGE_POLICY, policyMeta, STAND_INS } from "./sandbox";

export type { Neighbor } from "./resources";

export interface InteractivePage {
  html: string;
  /** One of the limits for local resources was reached. */
  skipped: boolean;
}

const isRelative = (url: string) => !!url && !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("//") && !url.startsWith("#");
const isRemote = (url: string) => /^(?:https?:)?\/\//i.test(url);
/** File text keeps a byte order mark for saving. In a page it would be text before the doctype or part of a sheet's first selector. */
const withoutBom = (text: string) => text.replace(/^\uFEFF/, "");
const isDataPicture = (url: string) => /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|svg\+xml)[;,]/i.test(url);

/** Read a neighbor once, but count every copy put into the document, including cache hits. */
class Budget {
  readonly resources: Resources;
  #placed = 0;
  #over = false;
  constructor(neighbor: Neighbor) {
    this.resources = new Resources(neighbor, FILE_LIMITS.pageResources);
  }
  get skipped() {
    return this.#over || this.resources.skipped;
  }
  async place(url: string, as: "picture" | "text"): Promise<string | null> {
    const data = await this.resources.get(url, as);
    if (data === null || (as === "picture" && !isDataPicture(data))) return null;
    const size = rawBytes(data, as);
    if (this.#placed + size > FILE_LIMITS.resourceTotalBytes) {
      this.#over = true;
      return null;
    }
    this.#placed += size;
    return data;
  }
}

/** Where a style sheet's own url() points, as seen from the page. */
const fromSheet = (sheet: string, url: string) => {
  if (url.startsWith("/") || url.startsWith("\\")) return url;
  const path = sheet.split(/[?#]/, 1)[0] ?? "";
  const sep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(0, sep + 1) + url;
};

async function localCss(css: string, budget: Budget, sheet = ""): Promise<string> {
  // Imports would resolve against the preview shell. Only explicit stylesheet links load other sheets.
  css = css.replace(/@import\b\s*(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;{}]*(?:;|$)/gi, "");
  const out: string[] = [];
  let start = 0;
  for (const match of css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    const url = match[2]?.trim() ?? "";
    if (!isRelative(url)) continue;
    const data = await budget.place(fromSheet(sheet, url), "picture");
    out.push(css.slice(start, match.index), data ? 'url("' + data + '")' : "none");
    start = match.index + match[0].length;
  }
  return out.join("") + css.slice(start);
}

const pictureAttribute = (tag: string) => (tag === "video" ? "poster" : tag === "image" ? "href" : "src");

// A candidate URL ends at whitespace. Only trailing commas delimit candidates there:
// a data URL (or a file name) can itself contain commas.
async function localSourceSet(value: string, budget: Budget) {
  const candidates: string[] = [];
  const urls = /[^,\s]\S*/g;
  for (let match = urls.exec(value); match; match = urls.exec(value)) {
    const url = match[0].replace(/,+$/, "");
    let descriptor = "";
    if (url === match[0]) {
      const comma = value.indexOf(",", urls.lastIndex);
      const end = comma === -1 ? value.length : comma;
      descriptor = value.slice(urls.lastIndex, end).trim();
      urls.lastIndex = end + 1;
    }
    const src = await pictureSource(url, budget);
    if (src) candidates.push(descriptor ? src + " " + descriptor : src);
  }
  return candidates.join(", ");
}

async function pictureSource(url: string, budget: Budget) {
  if (isRemote(url) || isDataPicture(url)) return url;
  return isRelative(url) ? budget.place(url, "picture") : null;
}

async function localPictures(doc: Document, budget: Budget) {
  for (const el of doc.querySelectorAll("img, input[type=image], video[poster], image")) {
    const attr = pictureAttribute(el.localName);
    const url = el.getAttribute(attr)?.trim() ?? "";
    const data = await pictureSource(url, budget);
    if (data) el.setAttribute(attr, data);
    else if (el.localName === "image") el.remove();
    else el.removeAttribute(attr);
  }
  for (const el of doc.querySelectorAll("img[srcset], picture source[srcset]")) {
    const value = await localSourceSet(el.getAttribute("srcset") ?? "", budget);
    if (value) el.setAttribute("srcset", value);
    else el.removeAttribute("srcset");
  }
  for (const img of doc.querySelectorAll("img:not([src]):not([srcset])")) {
    if (!img.closest("picture")?.querySelector("source[srcset]")) img.replaceWith(img.getAttribute("alt") ?? "");
  }
}

async function localScripts(doc: Document, budget: Budget) {
  for (const el of doc.querySelectorAll("script[src]")) {
    const url = el.getAttribute("src")?.trim() ?? "";
    if (!isRelative(url)) continue;
    const source = await budget.place(url, "text");
    // A data URL keeps async/defer/module semantics and a literal closing tag inside the script intact.
    if (source === null) el.remove();
    else el.setAttribute("src", "data:text/javascript;charset=utf-8," + encodeURIComponent(source));
  }
}

async function localStyles(doc: Document, budget: Budget) {
  for (const style of doc.querySelectorAll("style")) style.textContent = await localCss(style.textContent ?? "", budget);
  for (const el of doc.querySelectorAll("[style]")) el.setAttribute("style", await localCss(el.getAttribute("style") ?? "", budget));
  for (const link of doc.querySelectorAll("link")) {
    const href = link.getAttribute("href")?.trim() ?? "";
    if (!/(^|\s)stylesheet(\s|$)/i.test(link.getAttribute("rel") ?? "")) {
      link.remove();
      continue;
    }
    if (isRemote(href) || href.startsWith("data:")) continue;
    const sheet = isRelative(href) ? await budget.place(href, "text") : null;
    if (sheet === null) {
      link.remove();
      continue;
    }
    const style = doc.createElement("style");
    style.textContent = await localCss(withoutBom(sheet), budget, href);
    if (link.hasAttribute("media")) style.setAttribute("media", link.getAttribute("media") ?? "");
    link.replaceWith(style);
  }
}

/** Parse inertly. Only the isolated frame gets to execute handlers and scripts or load remote content. */
export async function interactivePage(html: string, neighbor: Neighbor): Promise<InteractivePage> {
  const doc = new DOMParser().parseFromString(withoutBom(html), "text/html");
  const budget = new Budget(neighbor);
  for (const el of doc.querySelectorAll("iframe, frame, frameset, object, embed, applet, portal, base, meta[http-equiv]")) el.remove();
  for (const el of doc.querySelectorAll("a, area, form, [formaction], [formtarget]")) {
    for (const attr of ["href", "xlink:href", "ping", "download", "target", "action", "formaction", "formtarget"]) el.removeAttribute(attr);
  }
  await localStyles(doc, budget);
  await localPictures(doc, budget);
  await localScripts(doc, budget);
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.body);
  head.insertAdjacentHTML(
    "afterbegin",
    policyMeta(PAGE_POLICY) + STAND_INS + '<meta name="referrer" content="no-referrer"><style>:root{color-scheme:light;background:Canvas;color:CanvasText}</style>',
  );
  return { html: "<!doctype html>" + doc.documentElement.outerHTML, skipped: budget.skipped };
}
