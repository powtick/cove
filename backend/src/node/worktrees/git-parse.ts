// Pure parsers for `git worktree list --porcelain`, `git status --porcelain`, and git remote URLs.

export interface ParsedGitWorktree {
  readonly path: string;
  readonly head?: string;
  readonly branch?: string;
  readonly detached: boolean;
  readonly bare: boolean;
}

/** Parses `git worktree list --porcelain` stdout into structured checkout entries. */
export function parseGitWorktreePorcelain(stdout: string): ParsedGitWorktree[] {
  const entries: ParsedGitWorktree[] = [];
  let path: string | undefined;
  let head: string | undefined;
  let branch: string | undefined;
  let detached = false;
  let bare = false;

  const flush = () => {
    if (path === undefined) return;
    entries.push({
      path,
      ...(head === undefined ? {} : { head }),
      ...(branch === undefined ? {} : { branch }),
      detached,
      bare,
    });
    path = undefined;
    head = undefined;
    branch = undefined;
    detached = false;
    bare = false;
  };

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trimEnd();
    if (line.length === 0) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      path = line.slice("worktree ".length);
    } else if (line.startsWith("HEAD ")) {
      head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
    } else if (line === "detached") {
      detached = true;
    } else if (line === "bare") {
      bare = true;
    }
  }
  flush();
  return entries;
}

/** Counts changed files from `git status --porcelain`. */
export function countGitStatusChanges(stdout: string): number {
  let count = 0;
  for (const line of stdout.split("\n")) {
    if (line.trim().length > 0) count += 1;
  }
  return count;
}

/** Extracts a short display name and normalized identity from a git remote origin URL. */
export function parseGitRemote(remoteUrl: string): { readonly name?: string; readonly identity?: string } {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return {};

  // Match SCP-style `git@host:org/repo.git` or URL `https://host/org/repo.git`
  const scp = /^[^@]+@([^:]+):(.+)$/.exec(trimmed);
  let host: string;
  let pathPart: string;
  if (scp?.[1] && scp[2]) {
    host = scp[1].toLowerCase();
    pathPart = scp[2];
  } else {
    const proto = /^[a-z+]+:\/\/(?:[^@]+@)?([^/]+)\/(.+)$/i.exec(trimmed);
    if (!proto?.[1] || !proto[2]) return {};
    host = proto[1].toLowerCase();
    pathPart = proto[2];
  }
  const cleanPath = pathPart.replace(/\/+$/, "").replace(/\.git$/i, "");
  const segments = cleanPath.split("/").filter((s) => s.length > 0);
  const name = segments.at(-1);
  return {
    ...(name === undefined ? {} : { name }),
    identity: `${host}/${cleanPath}`,
  };
}

/** The remote named at the start of `<remote>/<branch>`, the longest when names are prefixes of each other, and the rest. */
export function remoteOf(ref: string, remotes: readonly string[]): { readonly remote: string; readonly branch: string } | undefined {
  let longest: string | undefined;
  for (const remote of remotes) {
    if (ref.startsWith(`${remote}/`) && (longest === undefined || remote.length > longest.length)) longest = remote;
  }
  return longest === undefined ? undefined : { remote: longest, branch: ref.slice(longest.length + 1) };
}

/** A branch as `repo/branches` lists it, with the key it is sorted and paged by (local ones before remote ones). */
export interface ListedBranch {
  readonly key: string;
  readonly name: string;
  readonly remote?: string;
  readonly worktree?: string;
}

/**
 * Branches from `git for-each-ref --format=%(refname) refs/heads refs/remotes`: local ones, then remote ones whose
 * remote is in `remotes` and that have no local branch of the same name (`<remote>/HEAD` left out), each by name.
 * `checkedOut` maps a local branch to the worktree it is checked out in.
 */
export function listBranches(refs: string, remotes: readonly string[], checkedOut: ReadonlyMap<string, string>): ListedBranch[] {
  const names = refs.split("\n").map((line) => line.trim());
  const locals = new Set(names.filter((ref) => ref.startsWith("refs/heads/")).map((ref) => ref.slice("refs/heads/".length)));
  const listed: ListedBranch[] = [...locals].map((name) => {
    const worktree = checkedOut.get(name);
    return { key: `l:${name}`, name, ...(worktree === undefined ? {} : { worktree }) };
  });
  for (const ref of names) {
    if (!ref.startsWith("refs/remotes/")) continue;
    const name = ref.slice("refs/remotes/".length);
    const found = remoteOf(name, remotes);
    if (found === undefined || found.branch === "HEAD" || locals.has(found.branch)) continue;
    listed.push({ key: `r:${name}`, name, remote: found.remote });
  }
  return listed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
