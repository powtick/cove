import { type ErrorName, GENERAL_ERRORS, type OpName } from "../../src/ops/index.js";
import { WORKTREE_LOOKUP_ERRORS } from "../../src/ops/worktree.js";

export const generalErrors: ReadonlySet<string> = new Set(GENERAL_ERRORS);

// These operations name the shared failures callers need to handle in both the table and api.md.
const worktreeLookup = [...WORKTREE_LOOKUP_ERRORS, "host_unreachable"] as const;
export const explicitErrors: ReadonlyMap<string, readonly ErrorName[]> = new Map<OpName, readonly ErrorName[]>([
  ["session/create", worktreeLookup],
  ["topic/start", worktreeLookup],
  ["topic/replace", worktreeLookup],
  ["worktree/remove", worktreeLookup],
  ["plugin/deliver", worktreeLookup],
]);
