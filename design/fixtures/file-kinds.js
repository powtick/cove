// @ts-check
/**
 * How the file page shows a file (design/files.md §7): which view opens first and which language colors its
 * source. One rule for both clients; the iPhone mirrors it in Swift (`FileKind`), and both test it against
 * file-kinds.json. Only the name and the first line are read: never the rest of the content.
 */

import { isWindowsPlatform } from "./path-forms.js";

/**
 * The languages the source view colors, by id, with the name the language menu shows. Names are the languages'
 * own and are not translated.
 */
export const LANGUAGE_NAMES = Object.freeze({
  c: "C",
  cpp: "C++",
  csharp: "C#",
  css: "CSS",
  diff: "Diff",
  dockerfile: "Dockerfile",
  go: "Go",
  html: "HTML",
  ini: "INI",
  java: "Java",
  javascript: "JavaScript",
  json: "JSON",
  jsx: "JSX",
  kotlin: "Kotlin",
  less: "Less",
  lua: "Lua",
  makefile: "Makefile",
  markdown: "Markdown",
  objectivec: "Objective-C",
  php: "PHP",
  protobuf: "Protocol Buffers",
  python: "Python",
  ruby: "Ruby",
  rust: "Rust",
  scss: "SCSS",
  shell: "Shell",
  sql: "SQL",
  swift: "Swift",
  toml: "TOML",
  tsx: "TSX",
  typescript: "TypeScript",
  vue: "Vue",
  xml: "XML",
  yaml: "YAML",
});

/** @typedef {keyof typeof LANGUAGE_NAMES} Language */

/**
 * What opens first: a rendered view (`markdown`, `html`, `csv`, `tsv`, `json`, `mermaid`), a picture (`image`,
 * `svg`, `pdf`), the source alone (`text`) or the page without a built-in preview (`binary`).
 * @typedef {"markdown" | "html" | "csv" | "tsv" | "json" | "mermaid" | "svg" | "image" | "pdf" | "text" | "binary"} View
 */

/** @typedef {{ view: View, language: Language | null }} Kind */

/** @type {Record<string, Language>} */
const EXTENSIONS = {
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  hh: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  cs: "csharp",
  css: "css",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  go: "go",
  htm: "html",
  html: "html",
  xhtml: "html",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  editorconfig: "ini",
  properties: "ini",
  java: "java",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  ndjson: "json",
  geojson: "json",
  webmanifest: "json",
  ipynb: "json",
  jsx: "jsx",
  kt: "kotlin",
  kts: "kotlin",
  less: "less",
  lua: "lua",
  mk: "makefile",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  m: "objectivec",
  mm: "objectivec",
  php: "php",
  proto: "protobuf",
  py: "python",
  pyi: "python",
  pyw: "python",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  rs: "rust",
  scss: "scss",
  sass: "scss",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  fish: "shell",
  command: "shell",
  env: "shell",
  sql: "sql",
  swift: "swift",
  toml: "toml",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  vue: "vue",
  svelte: "html",
  xml: "xml",
  plist: "xml",
  xib: "xml",
  storyboard: "xml",
  svg: "xml",
  yaml: "yaml",
  yml: "yaml",
};

/**
 * Whole names that say more than their extension. Lockfiles are named one by one: `.lock` alone is no language
 * (yarn.lock and Gemfile.lock are neither JSON nor TOML), so an unknown one stays plain text.
 * @type {Record<string, Language | null>}
 */
const NAMES = {
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cmakelists.txt": "makefile",
  justfile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  vagrantfile: "ruby",
  brewfile: "ruby",
  fastfile: "ruby",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".profile": "shell",
  ".env": "shell",
  ".gitconfig": "ini",
  ".npmrc": "ini",
  ".editorconfig": "ini",
  "package-lock.json": "json",
  "composer.lock": "json",
  "flake.lock": "json",
  "package.resolved": "json",
  "bun.lock": "json",
  "deno.lock": "json",
  "cargo.lock": "toml",
  "poetry.lock": "toml",
  "uv.lock": "toml",
  "pdm.lock": "toml",
  pipfile: "toml",
  "pipfile.lock": "json",
  "pnpm-lock.yaml": "yaml",
  "podfile.lock": "yaml",
  "pubspec.lock": "yaml",
  "yarn.lock": null,
  "gemfile.lock": null,
  "mix.lock": null,
  "go.sum": null,
};

/** Interpreters a first `#!` line names. @type {Record<string, Language>} */
const SHEBANGS = {
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ksh: "shell",
  dash: "shell",
  fish: "shell",
  python: "python",
  python2: "python",
  python3: "python",
  node: "javascript",
  bun: "javascript",
  deno: "typescript",
  "ts-node": "typescript",
  tsx: "typescript",
  ruby: "ruby",
  php: "php",
  lua: "lua",
  swift: "swift",
};

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "heic", "heif", "tif", "tiff"]);

/** Formats that are never text, even when their first bytes decode. */
const BINARIES = new Set([
  "zip",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "rar",
  "tar",
  "dmg",
  "pkg",
  "iso",
  "app",
  "exe",
  "msi",
  "jar",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "key",
  "numbers",
  "pages",
  "mp3",
  "m4a",
  "wav",
  "flac",
  "aac",
  "mp4",
  "mov",
  "m4v",
  "webm",
  "mkv",
  "avi",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "sqlite",
  "db",
  "wasm",
  "o",
  "a",
  "so",
  "dylib",
]);

/** @param {string} name @param {string} [platform] */
function lower(name, platform) {
  const cut = isWindowsPlatform(platform) ? Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) : name.lastIndexOf("/");
  return (name.slice(cut + 1) || name).toLowerCase();
}

/** The extension without its dot, lowercased; "" for none (a leading dot names a file, not an extension).
 * @param {string} name @param {string} [platform] */
export function extensionOf(name, platform) {
  const base = lower(name, platform);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/**
 * The language a first line names: a `#!` interpreter (`/usr/bin/env -S python3 -u` too), `<?xml`, an HTML doctype.
 * @param {string | undefined} first
 * @returns {Language | null}
 */
function fromFirstLine(first) {
  const line = (first ?? "").replace(/^﻿/, "").trim();
  if (line.startsWith("#!")) {
    const words = line.slice(2).trim().split(/\s+/);
    let program = (words[0] ?? "").split("/").at(-1) ?? "";
    if (program === "env") program = words.slice(1).find((w) => !w.startsWith("-") && !w.includes("=")) ?? "";
    const bare = program.replace(/[\d.]+$/, "");
    return SHEBANGS[program] ?? SHEBANGS[bare] ?? null;
  }
  if (/^<\?xml\b/i.test(line)) return "xml";
  if (/^<!doctype html\b/i.test(line) || /^<html[\s>]/i.test(line)) return "html";
  return null;
}

/**
 * The language a file's source is colored in: its whole name, then its extension, then its first line; null
 * when none says (plain text).
 * @param {string} name
 * @param {string} [first]
 * @param {string} [platform]
 * @returns {Language | null}
 */
export function languageOf(name, first, platform) {
  const base = lower(name, platform);
  if (base in NAMES) return NAMES[base] ?? null;
  if (base.startsWith("dockerfile.") || base.endsWith(".dockerfile")) return "dockerfile";
  if (/^\.env\./.test(base)) return "shell";
  const ext = extensionOf(base, platform);
  if (ext && ext in EXTENSIONS) return EXTENSIONS[ext] ?? null;
  return fromFirstLine(first);
}

/**
 * How a file opens. `binary` comes from the node (a NUL in the first 8 KB) or from a format that is never text;
 * a picture or PDF opens as such whatever the node says.
 * @param {string} name
 * @param {{ first?: string | undefined, binary?: boolean | undefined, platform?: string | undefined }} [what]
 * @returns {Kind}
 */
export function fileKind(name, what = {}) {
  const ext = extensionOf(name, what.platform);
  const base = lower(name, what.platform);
  if (ext === "pdf") return { view: "pdf", language: null };
  if (ext === "svg") return { view: "svg", language: "xml" };
  if (IMAGES.has(ext)) return { view: "image", language: null };
  if (BINARIES.has(ext)) return { view: "binary", language: null };
  if (what.binary) return { view: "binary", language: null };
  const language = languageOf(name, what.first, what.platform);
  if (ext === "csv") return { view: "csv", language: null };
  if (ext === "tsv" || ext === "tab") return { view: "tsv", language: null };
  if (ext === "mmd" || ext === "mermaid") return { view: "mermaid", language: null };
  if (language === "markdown") return { view: "markdown", language };
  if (language === "html" && ext !== "svelte") return { view: "html", language };
  if (language === "json" && !base.endsWith(".lock") && ext !== "jsonl" && ext !== "ndjson" && ext !== "jsonc" && ext !== "json5") return { view: "json", language };
  return { view: "text", language };
}

/** Rendered views that also have a source to switch to. @param {View} view */
export const hasSource = (view) => view === "markdown" || view === "html" || view === "csv" || view === "tsv" || view === "json" || view === "mermaid" || view === "svg";

/**
 * Formats Cove never hands to another app from its own menu: programs, installers, scripts that run when
 * opened, and links that lead elsewhere (design/files.md §8). Quick Look and Save a Copy stay.
 */
const NOT_OPENED = new Set([
  "app",
  "command",
  "tool",
  "terminal",
  "sh",
  "bash",
  "zsh",
  "csh",
  "ksh",
  "fish",
  "py",
  "pyw",
  "pyc",
  "rb",
  "pl",
  "php",
  "scpt",
  "scptd",
  "applescript",
  "workflow",
  "action",
  "pkg",
  "mpkg",
  "dmg",
  "iso",
  "exe",
  "msi",
  "bat",
  "cmd",
  "com",
  "ps1",
  "vbs",
  "jar",
  "webloc",
  "inetloc",
  "fileloc",
  "url",
  "desktop",
  "mobileconfig",
  "prefpane",
  "saver",
  "kext",
  "plugin",
  "bundle",
  "appex",
  "xpc",
  "dylib",
  "so",
]);

/**
 * The file page's limits (design/files.md §7), the same on both clients: the iPhone has them in `FileLimits` and both
 * tests compare them with `limits` in file-kinds.json. Pictures and styles a document pulls in by itself are counted
 * in raw bytes, once per file: at most `resourceBytes` each and `resourceTotalBytes` together, at most `pageResources`
 * for an HTML page and `documentPictures` for a Markdown document; the rest stay out, and the page says so.
 */
export const FILE_LIMITS = Object.freeze({
  resourceBytes: 8 * 1024 * 1024,
  resourceTotalBytes: 24 * 1024 * 1024,
  pageResources: 60,
  documentPictures: 24,
  /** An attachment's text shown in its page; a bigger one offers Quick Look, Open and Download. */
  attachmentTextBytes: 5 * 1024 * 1024,
  /** Table rows drawn at once, and read at all. */
  tablePage: 500,
  tableMaxRows: 20_000,
});

/** Whether “Open” may hand this file to another app (an extensionless file counts as a possible program).
 * @param {string} name @param {string} [platform] */
export function mayOpen(name, platform) {
  // A name ending in a slash is a folder (an app bundle is one): never a file to hand over.
  if (/[/\\]$/.test(name)) return false;
  const ext = extensionOf(name, platform);
  return ext !== "" && !NOT_OPENED.has(ext);
}
