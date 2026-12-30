// @ts-check
/**
 * The file panel (design/files.md, docs/architecture/files.md) over a sample disk: what a device's `fs/*` operations
 * answer. `diskOf` builds one device's disk from files.json and the snapshot's checkouts; the rest read it or return a
 * new one (nothing mutates, nothing reads the clock). Paths are absolute, in the device's native syntax.
 */

import { branchKey, groupKey } from "./attention.js";
import {
  displayNameFor,
  displayRelativePathFor,
  expandHomeFor,
  isPathWithinFor,
  isWindowsPlatform,
  joinPathFor,
  joinRelativePathFor,
  parentPathFor,
  relativePathFor,
  samePathFor,
} from "./path-forms.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./attention.js").Session} Session */

/** Files over this many bytes are view-only; the same as the backend's `FS_EDIT_MAX_BYTES` (desktop/test/files.test.ts). */
export const FS_EDIT_MAX_BYTES = 32 * 1024 * 1024;

/** How many hits `@` lists; the same as the backend's `FS_SEARCH_DEFAULT_LIMIT`. */
export const FS_SEARCH_LIMIT = 20;

/** @typedef {"A" | "M" | "D" | "U"} GitMark */
/** @typedef {{ mime: string, size: number, src?: string }} Binary */
/** A file: text lines, or a binary; `size` overrides the text's own (the samples' large lockfile). */
/** @typedef {{ text?: string[], binary?: Binary, size?: number }} Node */
/** A repository at its root: HEAD's files by relative path, what is staged as new, what git ignores (prefixes). */
/** @typedef {{ head: Record<string, Node>, staged: string[], ignored: string[] }} Repo */
/** @typedef {{ platform: string, home: string, files: Record<string, Node>, dirs: string[], repos: Record<string, Repo> }} Disk */

/**
 * One row of `fs/list`. `changed`: a directory with changes inside; `denied`: a directory that never opens
 * (`path_denied`); `ignored`: git ignores it.
 * @typedef {{ name: string, path: string, kind: "dir" | "file", size?: number, git?: GitMark, changed?: boolean, denied?: boolean, ignored?: boolean }} Entry
 */

/**
 * `fs/git_diff`'s hunk: `lines` contain removals (`-`), additions (`+`) and optional context (space).
 * @typedef {{ old_start: number, old_lines: number, new_start: number, new_lines: number, lines: string[] }} Hunk
 */

/** What a repository's sample looks like in files.json; `{repo}` in the generic one becomes the repository's name. */
/** @typedef {{ files: Record<string, string[]>, sizes?: Record<string, number>, binary?: Record<string, Binary>, extra?: Record<string, Binary>, ignored?: string[] }} RepoSample */
/** @typedef {{ modified?: Record<string, string[]>, added?: Record<string, string[]>, untracked?: Record<string, string[]>, deleted?: string[] }} Overlay */
/** @typedef {Record<string, { dirs: string[], files: Record<string, string[]> }>} AroundData */
/**
 * @typedef {object} FilesData
 * @property {Record<string, string>} home
 * @property {string} default_home
 * @property {string[]} topic_progress
 * @property {AroundData} around
 * @property {AroundData} [around_windows]
 * @property {Record<string, RepoSample>} repos  by name; `*` for the rest
 * @property {Record<string, Overlay>} checkouts  `<device>:<path>` → what differs from HEAD
 */

/** Protected paths used by sample disks (docs/architecture/files.md §2, backend/src/node/fs/policy-rules.ts). */
const DENIED_COMMON = [".ssh", ".aws", ".gnupg", ".cove/node", ".cove/hub", ".codex/auth.json", ".claude/.credentials.json"];

const DENIED_POSIX = [
  ...DENIED_COMMON,
  "Library/Keychains",
  "Library/Safari",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
  ".local/share/keyrings",
  ".config/google-chrome",
  ".config/chromium",
  ".mozilla",
];

const DENIED_WINDOWS = [
  ...DENIED_COMMON,
  "AppData/Local/Microsoft/Credentials",
  "AppData/Roaming/Microsoft/Credentials",
  "AppData/Local/Microsoft/Vault",
  "AppData/Local/Google/Chrome/User Data",
  "AppData/Local/Microsoft/Edge/User Data",
  "AppData/Roaming/Mozilla/Firefox",
];

/** @param {string} path @param {string} [platform] */
export const nameOf = (path, platform) => displayNameFor(platform, path);

/** @param {string} path @param {string} [platform] */
export const parentOf = (path, platform) => parentPathFor(platform, path);

/** `path` is `dir` or inside it. @param {string} path @param {string} dir @param {string} [platform] */
export const within = (path, dir, platform) => isPathWithinFor(platform, path, dir);

/** `path` relative to `dir` in native separator form ("" for `dir` itself). @param {string} path @param {string} dir @param {string} [platform] */
export const relative = (path, dir, platform) => displayRelativePathFor(platform, dir, path) ?? "";

/** @param {Record<string, Node>} files @param {string} platform @param {string} path */
function fileKey(files, platform, path) {
  if (path in files) return path;
  if (!isWindowsPlatform(platform)) return undefined;
  return Object.keys(files).find((key) => samePathFor(platform, key, path));
}

/** @param {Disk} disk @param {string} path */
const dirKey = (disk, path) => (disk.dirs.includes(path) ? path : isWindowsPlatform(disk.platform) ? disk.dirs.find((d) => samePathFor(disk.platform, d, path)) : undefined);

/**
 * The file's version. The node's is the content's sha256; a short FNV-1a hash stands in for it here.
 * @param {string[]} lines
 */
function versionOf(lines) {
  let h = 0x811c9dc5;
  const s = lines.join("\n");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** @param {Node} node */
const sizeOf = (node) => node.size ?? node.binary?.size ?? new TextEncoder().encode((node.text ?? []).join("\n")).length;

/** @param {Node} a @param {Node} b */
const same = (a, b) => (a.binary || b.binary ? a.binary?.mime === b.binary?.mime && a.binary?.size === b.binary?.size : (a.text ?? []).join("\n") === (b.text ?? []).join("\n"));

/** @param {AroundData} around @param {string} platform @param {string} home @param {Record<string, Node>} files @param {Set<string>} dirs */
function seedAround(around, platform, home, files, dirs) {
  const windows = isWindowsPlatform(platform);
  for (const [at, level] of Object.entries(around)) {
    if (windows && (at.startsWith("/") || at.startsWith("~/Library"))) continue;
    const dir = expandHomeFor(platform, at, home);
    dirs.add(dir);
    for (const d of level.dirs) {
      if (windows && at === "~" && d === "Library") continue;
      dirs.add(joinPathFor(platform, dir, d));
    }
    for (const [name, text] of Object.entries(level.files)) files[joinPathFor(platform, dir, name)] = { text };
  }
}

/**
 * One device's disk: what lies around the code (files.json `around`), every checkout of the snapshot on it, plain
 * directories as they are, git ones from their repository's HEAD with the checkout's own changes on top.
 * @param {FilesData} data
 * @param {Snapshot} snap
 * @param {string} machine
 * @param {Disk} [existing] Add newly created checkouts without repopulating edited or deleted files.
 * @returns {Disk}
 */
export function diskOf(data, snap, machine, existing) {
  const platform = existing?.platform ?? snap.machines.find((m) => m.id === machine)?.platform ?? "macos";
  const windows = isWindowsPlatform(platform);
  const home = existing?.home ?? data.home[machine] ?? data.default_home;
  /** @type {Record<string, Node>} */
  const files = { ...existing?.files };
  const dirs = new Set(existing?.dirs ?? [home]);
  /** @type {Record<string, Repo>} */
  const repos = { ...existing?.repos };
  if (!existing) {
    seedAround(data.around, platform, home, files, dirs);
    if (windows && data.around_windows) seedAround(data.around_windows, platform, home, files, dirs);
  }
  const homes = (snap.topics ?? []).filter((topic) => topic.home?.device === machine).map((topic) => ({ root: topic.home?.path, name: topic.name }));
  for (const s of snap.sessions) if (s.machine === machine && s.home_path) homes.push({ root: s.home_path, name: s.repo });
  for (const { root, name } of homes) {
    if (!root || dirs.has(root)) continue;
    dirs.add(root);
    for (const dir of [".claude", "plans", "conclusions", "outputs"]) dirs.add(joinPathFor(platform, root, dir));
    const head = {
      ".claude/settings.json": { text: [JSON.stringify({ autoMemoryEnabled: false })] },
      "AGENTS.md": { text: ["# " + name] },
      "CLAUDE.md": { text: ["@AGENTS.md"] },
      "progress.md": { text: data.topic_progress },
    };
    for (const [rel, node] of Object.entries(head)) files[joinPathFor(platform, root, rel)] = node;
    repos[root] = { head, staged: [], ignored: [] };
  }
  const plain = (snap.projects ?? []).filter((p) => p.machine === machine && !p.git).map((p) => ({ repo: p.name, path: p.path, git: false }));
  const checkouts = snap.worktrees.filter((w) => w.machine === machine).map((w) => ({ repo: w.repo, path: w.path, git: true }));
  for (const c of [...checkouts, ...plain]) {
    const root = expandHomeFor(platform, c.path, home);
    if (existing?.dirs.some((d) => samePathFor(platform, d, root))) continue;
    const sample = repoSample(data, c.repo);
    /** @type {Record<string, Node>} */
    const head = {};
    for (const [rel, text] of Object.entries(sample.files)) head[rel] = { text, ...(sample.sizes?.[rel] ? { size: sample.sizes[rel] } : {}) };
    for (const [rel, binary] of Object.entries(sample.binary ?? {})) head[rel] = { binary };
    const over = data.checkouts[`${machine}:${c.path}`] ?? {};
    for (const [rel, node] of Object.entries(head)) if (!over.deleted?.includes(rel)) files[joinRelativePathFor(platform, root, rel)] = node;
    for (const [rel, binary] of Object.entries(sample.extra ?? {})) files[joinRelativePathFor(platform, root, rel)] = { binary };
    for (const [rel, text] of Object.entries({ ...over.modified, ...over.added, ...over.untracked })) files[joinRelativePathFor(platform, root, rel)] = { text };
    dirs.add(root);
    if (c.git) repos[root] = { head, staged: Object.keys(over.added ?? {}), ignored: sample.ignored ?? [] };
  }
  for (const path of Object.keys(files)) for (let d = parentOf(path, platform); d && !dirs.has(d); d = parentOf(d, platform)) dirs.add(d);
  for (const d of [...dirs]) for (let p = parentOf(d, platform); p && !dirs.has(p); p = parentOf(p, platform)) dirs.add(p);
  return { platform, home, files, dirs: [...dirs].sort(), repos };
}

/** @param {FilesData} data @param {string} repo @returns {RepoSample} */
function repoSample(data, repo) {
  const own = data.repos[repo];
  if (own) return own;
  const generic = data.repos["*"] ?? { files: {} };
  /** @type {Record<string, string[]>} */
  const files = {};
  for (const [rel, text] of Object.entries(generic.files)) files[rel] = text.map((l) => l.replaceAll("{repo}", repo));
  return { ...generic, files };
}

/** The session's own checkout or plain directory, before expanding the device's home.
 * @param {Snapshot} snap @param {Session} session */
export function sessionDirectory(snap, session) {
  if (session.home_topic) return session.home_path ?? snap.topics?.find((t) => t.id === session.home_topic && t.home?.device === session.machine)?.home?.path;
  const branch = branchKey(session);
  const w = snap.worktrees.find((x) => branchKey(x) === branch);
  return w?.path ?? snap.projects?.find((p) => !p.git && groupKey(p) === groupKey(session))?.path;
}

/** @param {Disk} disk @param {Snapshot} snap @param {Session} session */
export function sessionRoot(disk, snap, session) {
  const at = sessionDirectory(snap, session);
  if (!at) return undefined;
  return expandHomeFor(disk.platform, at, disk.home);
}

/** Never opens: a secret under the home, resolved like the node does. @param {Disk} disk @param {string} path */
function isDenied(disk, path) {
  const denied = isWindowsPlatform(disk.platform) ? DENIED_WINDOWS : DENIED_POSIX;
  return denied.some((d) => within(path, joinRelativePathFor(disk.platform, disk.home, d), disk.platform));
}

/** The panel may change it: in the home, not a secret. @param {Disk} disk @param {string} path */
export const inHome = (disk, path) => within(path, disk.home, disk.platform) && !isDenied(disk, path);

/** The repository `path` is in: the deepest root above it. @param {Disk} disk @param {string} path */
export function repoOf(disk, path) {
  let best = null;
  for (const root of Object.keys(disk.repos)) if (within(path, root, disk.platform) && (!best || root.length > best.length)) best = root;
  return best;
}

/**
 * `fs/git_status` of the repository `path` is in: changed files by absolute path. Untracked is U unless staged (A);
 * ignored files are left out. Empty outside a repository.
 * @param {Disk} disk
 * @param {string} path
 * @returns {Record<string, GitMark>}
 */
export function gitStatus(disk, path) {
  const root = repoOf(disk, path);
  if (!root) return {};
  const repo = disk.repos[root];
  /** @type {Record<string, GitMark>} */
  const out = {};
  if (!repo) return out;
  for (const [rel, node] of Object.entries(repo.head)) {
    const full = joinRelativePathFor(disk.platform, root, rel);
    const key = fileKey(disk.files, disk.platform, full);
    const now = key ? disk.files[key] : undefined;
    if (!now) out[full] = "D";
    else if (!same(now, node)) out[key ?? full] = "M";
  }
  for (const file of Object.keys(disk.files)) {
    if (!within(file, root, disk.platform) || repoOf(disk, file) !== root) continue;
    const rel = relativePathFor(disk.platform, root, file) ?? "";
    if (rel in repo.head || isIgnored(repo, rel)) continue;
    out[file] = repo.staged.includes(rel) ? "A" : "U";
  }
  return out;
}

/** @param {Repo} repo @param {string} rel */
const isIgnored = (repo, rel) => repo.ignored.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p));

/**
 * `fs/list`: one directory, folders first, then files, each by name; `.git` never shows. A tracked file that is gone
 * stays in its place as D.
 * @param {Disk} disk
 * @param {string} dir
 * @returns {{ entries: Entry[] } | { error: "path_denied" | "not_found" }}
 */
export function list(disk, dir) {
  if (isDenied(disk, dir)) return { error: "path_denied" };
  const resolvedDir = dirKey(disk, dir);
  if (!resolvedDir) return { error: "not_found" };
  const p = disk.platform;
  const marks = gitStatus(disk, resolvedDir);
  const root = repoOf(disk, resolvedDir);
  const repo = root ? disk.repos[root] : null;
  /** @type {Map<string, Entry>} */
  const rows = new Map();
  for (const d of disk.dirs) {
    const up = parentOf(d, p);
    if (!samePathFor(p, d, resolvedDir) && up && samePathFor(p, up, resolvedDir)) rows.set(d, { name: nameOf(d, p), path: d, kind: "dir" });
  }
  for (const f of [...Object.keys(disk.files), ...Object.keys(marks)]) {
    const up = parentOf(f, p);
    if (up && samePathFor(p, up, resolvedDir)) rows.set(f, { name: nameOf(f, p), path: f, kind: "file" });
    else if (up && within(up, resolvedDir, p) && !samePathFor(p, up, resolvedDir) && marks[f] === "D") {
      const top = joinPathFor(p, resolvedDir, (relativePathFor(p, resolvedDir, f) ?? "").split("/")[0] ?? "");
      if (!rows.has(top)) rows.set(top, { name: nameOf(top, p), path: top, kind: "dir" });
    }
  }
  for (const row of rows.values()) {
    if (row.kind === "file") {
      const node = disk.files[row.path];
      if (node) row.size = sizeOf(node);
      const mark = marks[row.path];
      if (mark) row.git = mark;
    } else if (isDenied(disk, row.path)) row.denied = true;
    else if (Object.keys(marks).some((f) => within(f, row.path, p))) row.changed = true;
    if (repo && root && within(row.path, root, p) && isIgnored(repo, (relativePathFor(p, root, row.path) ?? "") + (row.kind === "dir" ? "/" : ""))) row.ignored = true;
  }
  return { entries: [...rows.values()].sort(byName) };
}

/** Folders first, then files, each by name. @param {Entry} a @param {Entry} b */
export function byName(a, b) {
  if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * The changed files under `dir` for 「仅显示有改动的文件」, by path (D included).
 * @param {Disk} disk
 * @param {string} dir
 */
export function changedFiles(disk, dir) {
  return Object.keys(gitStatus(disk, dir))
    .filter((f) => within(f, dir, disk.platform))
    .sort();
}

/**
 * `fs/read`: the whole file here (the product reads a large one in chunks). `editable`: in the home, text, at most
 * `FS_EDIT_MAX_BYTES`. `head`: HEAD's lines for the editor's marks, null when git has none (untracked, outside a repo).
 * @param {Disk} disk
 * @param {string} path
 * @returns {{ text?: string[], binary?: Binary, size: number, version: string, editable: boolean, head: string[] | null } | { error: "path_denied" | "not_found" }}
 */
export function read(disk, path) {
  if (isDenied(disk, path)) return { error: "path_denied" };
  const key = fileKey(disk.files, disk.platform, path);
  const node = key ? disk.files[key] : undefined;
  if (!node || !key) return { error: "not_found" };
  const size = sizeOf(node);
  const root = repoOf(disk, key);
  const repo = root ? disk.repos[root] : null;
  const rel = root ? (relativePathFor(disk.platform, root, key) ?? "") : "";
  const head = repo && !node.binary ? (repo.head[rel]?.text ?? (repo.staged.includes(rel) ? [] : null)) : null;
  const editable = inHome(disk, key) && !node.binary && size <= FS_EDIT_MAX_BYTES;
  return node.binary
    ? { binary: node.binary, size, version: versionOf([node.binary.mime, String(node.binary.size)]), editable: false, head: null }
    : { text: node.text ?? [], size, version: versionOf(node.text ?? []), editable, head };
}

/** Check the draft in bytes before offering to save it on exit. @param {string[]} text */
export const exceedsEditLimit = (text, limit = FS_EDIT_MAX_BYTES, crlf = false) => sizeOf({ text }) + (crlf ? Math.max(text.length - 1, 0) : 0) > limit;

/**
 * `fs/write`: the whole file, against the version it was read at (`null`: a new file).
 * @param {Disk} disk
 * @param {string} path
 * @param {string[]} text
 * @param {string | null} base
 * @param {number} [limit]
 * @returns {{ disk: Disk, version: string } | { error: "file_changed", version: string } | { error: "file_exists" | "file_too_large" | "read_only_path" | "path_denied" }}
 */
export function write(disk, path, text, base, limit) {
  if (isDenied(disk, path)) return { error: "path_denied" };
  if (!within(path, disk.home, disk.platform)) return { error: "read_only_path" };
  const existingKey = fileKey(disk.files, disk.platform, path);
  const node = existingKey ? disk.files[existingKey] : undefined;
  if (base === null && node) return { error: "file_exists" };
  if (node && base !== null) {
    const now = node.binary ? null : versionOf(node.text ?? []);
    if (now !== base) return { error: "file_changed", version: now ?? "" };
  }
  if (exceedsEditLimit(text, limit)) return { error: "file_too_large" };
  const target = existingKey ?? path;
  const files = { ...disk.files, [target]: { text } };
  const dirs = new Set(disk.dirs);
  for (let d = parentOf(target, disk.platform); d && !dirs.has(d); d = parentOf(d, disk.platform)) dirs.add(d);
  return { disk: { ...disk, files, dirs: [...dirs].sort() }, version: versionOf(text) };
}

/**
 * `fs/trash`: a file or a folder into the trash, only in the home. A tracked file then lists as D.
 * @param {Disk} disk
 * @param {string} path
 * @returns {{ disk: Disk } | { error: "read_only_path" | "path_denied" | "not_found" }}
 */
export function trash(disk, path) {
  if (isDenied(disk, path)) return { error: "path_denied" };
  if (!within(path, disk.home, disk.platform)) return { error: "read_only_path" };
  if (!fileKey(disk.files, disk.platform, path) && !dirKey(disk, path)) return { error: "not_found" };
  const files = Object.fromEntries(Object.entries(disk.files).filter(([f]) => !within(f, path, disk.platform)));
  return { disk: { ...disk, files, dirs: disk.dirs.filter((d) => !within(d, path, disk.platform)) } };
}

/**
 * Where 「另存为副本」 writes: 「名字 副本.扩展名」 in the same folder, then 「名字 副本 2.扩展名」 and on.
 * @param {Disk} disk
 * @param {string} path
 * @param {string} word the language's 「副本」
 */
export function copyPath(disk, path, word) {
  for (let n = 1; ; n++) {
    const at = copyName(path, word, n, disk.platform);
    if (!fileKey(disk.files, disk.platform, at) && !dirKey(disk, at)) return at;
  }
}

/** @param {string} path @param {string} word @param {number} n @param {string} [platform] */
export function copyName(path, word, n, platform) {
  const dir = parentOf(path, platform) ?? (isWindowsPlatform(platform) ? "" : "/");
  const name = nameOf(path, platform);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  return joinPathFor(platform, dir, `${stem} ${word}${n > 1 ? ` ${n}` : ""}${ext}`);
}

/**
 * `fs/git_diff`: how `now` differs from HEAD's `head`, as hunks (a line diff, no context lines).
 * @param {string[]} head
 * @param {string[]} now
 * @returns {Hunk[]}
 */
export function diffHunks(head, now) {
  const n = head.length;
  const m = now.length;
  // Longest common subsequence of the lines from (i, j) on, filled from the end so the walk below goes forward.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  /** @param {number} i @param {number} j */
  const at = (i, j) => lcs[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i * w + j] = head[i] === now[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  /** @type {Hunk[]} */
  const hunks = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && head[i] === now[j]) {
      i++;
      j++;
      continue;
    }
    const oi = i;
    const oj = j;
    while ((i < n || j < m) && !(i < n && j < m && head[i] === now[j])) {
      if (j < m && (i >= n || at(i, j + 1) >= at(i + 1, j))) j++;
      else i++;
    }
    const old = head.slice(oi, i);
    const add = now.slice(oj, j);
    // git's convention: an empty side starts at the line before it.
    hunks.push({
      old_start: old.length ? oi + 1 : oi,
      old_lines: old.length,
      new_start: add.length ? oj + 1 : oj,
      new_lines: add.length,
      lines: [...old.map((l) => `-${l}`), ...add.map((l) => `+${l}`)],
    });
  }
  return hunks;
}

/** A hunk's header, as the diff renderer reads line numbers from it. @param {Hunk} h */
export const hunkHeader = (h) => `@@ -${h.old_start},${h.old_lines} +${h.new_start},${h.new_lines} @@`;

/**
 * The editor's marks beside the line numbers (files.md §2): added and modified lines (1-based), and where lines were
 * removed (the line after which, 0 = above the first). `hunk` maps each to its hunk's index, to open it.
 * @param {Hunk[]} hunks
 */
export function lineMarks(hunks) {
  /** @type {{ line: number, kind: "add" | "mod" | "del", hunk: number }[]} */
  const marks = [];
  hunks.forEach((h, hunk) => {
    // Unified hunks from the node include unchanged context. A sample hunk
    // has the same line prefixes, with no context.
    let line = h.new_start;
    let removed = false;
    let added = false;
    const end = () => {
      if (removed && !added) marks.push({ line: h.new_lines === 0 ? line : line - 1, kind: "del", hunk });
      removed = added = false;
    };
    for (const row of h.lines) {
      if (row.startsWith("-")) removed = true;
      else if (row.startsWith("+")) {
        marks.push({ line: line++, kind: removed ? "mod" : "add", hunk });
        added = true;
      } else if (row.startsWith(" ")) {
        end();
        line++;
      }
    }
    end();
  });
  return marks;
}

/**
 * `fs/search` for `@` in the input box: files and folders under the session's folder from git's list (ignored ones
 * skipped; outside a repository every file), matched on the path without case. A name starting with the query first,
 * then a name containing it, then a path containing it; shorter paths first. Empty query: the shallowest.
 * @param {Disk} disk
 * @param {string} root
 * @param {string} query
 * @param {number} [limit]
 * @returns {{ path: string, kind: "file" | "dir" }[]}
 */
export function search(disk, root, query, limit = FS_SEARCH_LIMIT) {
  const p = disk.platform;
  const repo = disk.repos[repoOf(disk, root) ?? ""];
  const q = (isWindowsPlatform(p) ? query.replace(/\\/g, "/") : query).toLowerCase();
  const seen = new Set();
  /** @type {{ path: string, kind: "file" | "dir", rank: number }[]} */
  const hits = [];
  /** @param {string} path @param {"file" | "dir"} kind */
  const consider = (path, kind) => {
    if (seen.has(path) || samePathFor(p, path, root) || isDenied(disk, path)) return;
    seen.add(path);
    const rel = relativePathFor(p, root, path);
    if (rel === undefined) return;
    if (repo && isIgnored(repo, rel + (kind === "dir" ? "/" : ""))) return;
    const name = nameOf(path, p).toLowerCase();
    const rank = !q ? rel.split("/").length : name.startsWith(q) ? 0 : name.includes(q) ? 1 : rel.toLowerCase().includes(q) ? 2 : -1;
    if (rank >= 0) hits.push({ path, kind, rank });
  };
  for (const f of Object.keys(disk.files)) {
    if (!within(f, root, p)) continue;
    consider(f, "file");
    for (let d = parentOf(f, p); d && !samePathFor(p, d, root) && within(d, root, p); d = parentOf(d, p)) consider(d, "dir");
  }
  hits.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  return hits.slice(0, limit).map(({ path, kind }) => ({ path, kind }));
}
