import { byName, type Entry, nameOf, parentOf, pathComparisonKey, samePathFor, within } from "../shared";
import type { RemoteTree } from "./panels";

/** The status is paged over the whole checkout. It includes deletions and descendants of
 * folders the user never opened, so the filtered tree needs no recursive listing. */
export function changedTree(tree: RemoteTree, dir: string, platform?: string) {
  const children = new Map<string, Entry[]>();
  const seen = new Set<string>();
  for (const [path, git] of Object.entries(tree.marks ?? {})) {
    if (!within(path, dir, platform) || samePathFor(platform, path, dir)) continue;
    let child = path;
    while (!samePathFor(platform, child, dir)) {
      const childKey = pathComparisonKey(platform, child);
      if (seen.has(childKey)) break;
      const parent = parentOf(child, platform);
      if (!parent) break;
      seen.add(childKey);
      const parentKey = pathComparisonKey(platform, parent);
      const entries = children.get(parentKey) ?? [];
      const item = { name: nameOf(child, platform), path: child };
      entries.push(samePathFor(platform, child, path) ? { ...item, kind: "file", git } : { ...item, kind: "dir", changed: true });
      children.set(parentKey, entries);
      child = parent;
    }
  }
  return children;
}

export function remoteEntries(tree: RemoteTree, dir: string, changes?: Map<string, Entry[]>, platform?: string): Entry[] {
  const folderItems = tree.folders[dir] ?? Object.entries(tree.folders).find(([key]) => samePathFor(platform, key, dir))?.[1];
  const items = changes ? changes.get(pathComparisonKey(platform, dir)) : folderItems;
  return (items ?? []).map((item) => (tree.denied.some((d) => samePathFor(platform, d, item.path)) ? { ...item, denied: true } : item)).sort(byName);
}
