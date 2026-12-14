// @ts-check
/** Project order in the two sample clients (components §1). Keys are the tree's, never display paths. */
import { connectionOf, groupRowKey } from "./attention.js";

/** @typedef {import("./attention.js").Snapshot} Snapshot */
/** @typedef {import("./targets.js").Project} Project */
/** @param {Project} p */
const id = (p) => p.id ?? p.name;

/** @param {Snapshot} snap @param {string} source */
export function projectOrder(snap, source) {
  const all = snap.projects ?? [];
  const p = all.find((candidate) => groupRowKey(candidate) === source);
  if (!p || connectionOf(snap, p.machine) !== "online") return [];
  return all.filter((candidate) => candidate.machine === p.machine).map(groupRowKey);
}

/**
 * The destination is the next project on the same device, or null for the end.
 * Only change that device's slots in the list. A cancelled or ineffective move records nothing.
 * @param {Snapshot} snap @param {string} source @param {string | null} before
 */
export function moveProject(snap, source, before) {
  const all = snap.projects ?? [];
  const project = all.find((p) => groupRowKey(p) === source);
  if (!project || connectionOf(snap, project.machine) !== "online") return null;
  const machine = project.machine;
  const own = all.filter((p) => p.machine === machine);
  const rest = own.filter((p) => p !== project);
  const at = before === null ? rest.length : rest.findIndex((p) => groupRowKey(p) === before);
  if (at < 0 || at === own.indexOf(project)) return null;
  const next = rest[at];
  rest.splice(at, 0, project);
  let i = 0;
  const projects = all.map((p) => (p.machine === machine ? (rest[i++] ?? p) : p));
  const request = { machine, workspace: id(project), ...(next ? { before: id(next) } : {}) };
  return { snap: { ...snap, projects }, request };
}

/** The two screen-reader actions. @param {string[]} order @param {string} source @param {number} step */
export function stepBefore(order, source, step) {
  const target = order.indexOf(source) + step;
  if (!order.includes(source) || target < 0 || target >= order.length) return;
  return order[target + (step > 0 ? 1 : 0)] ?? null;
}
