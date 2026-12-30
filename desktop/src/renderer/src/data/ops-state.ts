// Per-screen write operation feedback in the App: inline errors, `result_unknown` tracking, and
// pending-open session targets. A write whose result was lost is never replayed automatically;
// it stays here until the user checks `_cove/request/get` or dismisses it (api.md §1.4).

import type { JsonValue } from "@agent-bridge/protocol";
import { create } from "zustand";
import { scoped } from "./view";

export interface UnknownOp {
  readonly requestId: string;
  readonly hubId: string;
  readonly op: string;
  readonly checking: boolean;
  readonly note?: string;
  readonly onDone?: (result: JsonValue | undefined) => void;
}

/** The error of a change to a topic: it shows on the topics page, wherever the change was made. */
export const TOPICS_OPS = "topics";
/** The error of a mark on an inbox entry: it shows on the inbox page. */
export const INBOX_OPS = "inbox";

export interface PendingOpenTarget {
  readonly id: string;
  readonly face: "chat" | "terminal";
  /** The topic it opens on, once the hub's list has it with this main session. */
  readonly topic?: string | undefined;
  /** Come to by a notification: a topic's session opens on its topic. */
  readonly called?: boolean;
}

export type OpError = string | { key: "topics.homeFailed"; reason: string } | { key: "topics.homeOld"; device: string };

interface OpsState {
  readonly errors: Readonly<Record<string, OpError>>;
  readonly unknowns: Readonly<Record<string, UnknownOp>>;
  readonly pendingOpen: PendingOpenTarget | null;
  setError(key: string, reason: OpError): void;
  clearError(key: string): void;
  recordUnknown(key: string, op: Omit<UnknownOp, "checking">): void;
  setChecking(key: string, checking: boolean, note?: string): void;
  clearUnknown(key: string): void;
  expectOpen(id: string, face?: "chat" | "terminal", topic?: string): void;
  expectCalled(id: string): void;
  clearPendingOpen(): void;
  clearDomain(hubId: string): void;
  reset(): void;
}

export const useOpsState = create<OpsState>()((set) => ({
  errors: {},
  unknowns: {},
  pendingOpen: null,
  setError: (key, reason) => set((s) => ({ errors: { ...s.errors, [key]: reason } })),
  clearError: (key) =>
    set((s) => {
      if (!(key in s.errors)) return s;
      const { [key]: _gone, ...errors } = s.errors;
      return { errors };
    }),
  recordUnknown: (key, op) =>
    set((s) => {
      const { [key]: _gone, ...errors } = s.errors;
      return { errors, unknowns: { ...s.unknowns, [key]: { ...op, checking: false } } };
    }),
  setChecking: (key, checking, note) =>
    set((s) => {
      const cur = s.unknowns[key];
      if (!cur) return s;
      const next: UnknownOp = { ...cur, checking, ...(note === undefined ? {} : { note }) };
      return { unknowns: { ...s.unknowns, [key]: next } };
    }),
  clearUnknown: (key) =>
    set((s) => {
      if (!(key in s.unknowns)) return s;
      const { [key]: _gone, ...unknowns } = s.unknowns;
      return { unknowns };
    }),
  expectOpen: (id, face = "chat", topic) => set({ pendingOpen: { id, face, topic } }),
  expectCalled: (id) => set({ pendingOpen: { id, face: "chat", called: true } }),
  clearPendingOpen: () => set({ pendingOpen: null }),
  clearDomain: (hubId) =>
    set((s) => {
      const prefix = scoped(hubId, "");
      const keys = new Set([`domain:${hubId}`, `notify:${hubId}`, `update:${hubId}`, `tasks:${hubId}`]);
      const errors = Object.fromEntries(Object.entries(s.errors).filter(([k]) => !k.startsWith(prefix) && !k.startsWith(`device:${prefix}`) && !keys.has(k)));
      const unknowns = Object.fromEntries(Object.entries(s.unknowns).filter(([k, v]) => !k.startsWith(prefix) && v.hubId !== hubId));
      const pendingOpen = s.pendingOpen?.id.startsWith(prefix) ? null : s.pendingOpen;
      return { errors, unknowns, pendingOpen };
    }),
  reset: () => set({ errors: {}, unknowns: {}, pendingOpen: null }),
}));
