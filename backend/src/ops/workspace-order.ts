// Move within one device's ordered registry; an omitted anchor means the end.
import { pageToken, readPageToken } from "./page-token.js";

export function moveWorkspace<T extends { id: string }>(items: readonly T[], id: string, before?: string): readonly T[] | undefined {
  const from = items.findIndex((item) => item.id === id);
  const to = before === undefined ? items.length : items.findIndex((item) => item.id === before);
  const moving = items[from];
  if (!moving || to < 0) return undefined;
  if (from === to || from + 1 === to) return items;
  const next = items.slice();
  next.splice(from, 1);
  next.splice(from < to ? to - 1 : to, 0, moving);
  return next;
}

type WorkspaceKey = { device: string; position?: number | undefined };

export function compareWorkspaceOrder(a: WorkspaceKey, b: WorkspaceKey): number {
  if (a.device !== b.device) return a.device < b.device ? -1 : 1;
  return (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER);
}

export function workspacePageToken(device: string, position: number): string {
  return pageToken([device, String(position)]);
}

export function workspacePageAfter(token: string | undefined): { device: string; position: number } | null | undefined {
  if (token === undefined) return undefined;
  const parts = readPageToken(token, 2);
  const device = parts?.[0];
  const position = Number(parts?.[1]);
  if (!device || !Number.isSafeInteger(position) || position < 0 || String(position) !== parts?.[1]) return null;
  return { device, position };
}
