import { byName, type Entry, nameOf, parentOf, within } from "../shared";
import type { RemoteTree } from "./panels";

/** The status is paged over the whole checkout. It includes deletions and descendants of
 * folders the user never opened, so the filtered tree needs no recursive listing. */
export function changedTree(tree: RemoteTree, dir: string) {
  const children = new Map<string, Entry[]>();
  const seen = new Set<string>();
  for (const [path, git] of Object.entries(tree.marks ?? {})) {
    if (!within(path, dir) || path === dir) continue;
    let child = path;
    while (child !== dir && !seen.has(child)) {
      const parent = parentOf(child);
      if (!parent) break;
      seen.add(child);
      const entries = children.get(parent) ?? [];
      const item = { name: nameOf(child), path: child };
      entries.push(child === path ? { ...item, kind: "file", git } : { ...item, kind: "dir", changed: true });
      children.set(parent, entries);
      child = parent;
    }
  }
  return children;
}

export function remoteEntries(tree: RemoteTree, dir: string, changes?: Map<string, Entry[]>): Entry[] {
  const items = changes ? changes.get(dir) : tree.folders[dir];
  return (items ?? []).map((item) => (tree.denied.includes(item.path) ? { ...item, denied: true } : item)).sort(byName);
}
