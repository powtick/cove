import type { Interaction, Item, SessionState, Turn } from "@agent-bridge/protocol";
import type { BackgroundIndex, SessionWork } from "@design/fixtures/background.js";
import { createContext } from "react";
import { create } from "zustand";

export type Group = "agent" | "task" | "monitor" | "schedule";
export interface Entry {
  id: string;
  group: Group;
  kind?: string;
  displayName: string;
  name?: string;
  type?: string;
  request?: Interaction;
  launch?: Item;
  tool_call?: string;
  indexed?: boolean;
  depth?: number;
  active?: boolean;
  dot?: "run" | "err" | "wait";
  failed?: boolean;
  status?: string;
  current_step?: string;
  started_at?: string;
  ended_at?: string;
  duration_ms?: number;
  parent?: string;
  command?: string;
  description?: string;
  result?: string;
  last_line?: string;
  exit_code?: number;
  events?: number;
  last_event_at?: string;
  last_event_text?: string;
  expires_at?: string;
  prompt?: string;
  mode?: string;
  cron?: string;
  next_fire_at?: string;
}
interface Message {
  at?: string;
  retryable?: boolean;
  agent: string;
  text: string;
  queued: boolean;
  error?: string;
}
export interface Notice {
  item?: string;
  category: string;
  label: string;
}
interface Sample {
  title: string;
  now: string;
  turns: Turn[];
  goal?: string;
  tails: Record<string, string>;
  events: Record<string, { at: string; text: string }[]>;
}
interface Index {
  session: string;
  sample?: Sample;
  epoch?: number;
  created?: Map<string, string[]>;
  streams?: Readonly<Record<string, string>>;
  state: { activity: SessionState["activity"]; since: string; startup_blocked?: boolean; error?: SessionState["error"] };
  items: Item[];
  pending: Interaction | undefined;
  byId: Map<string, Entry>;
  calls: Map<string, string>;
  sections: { group: Group; rows: Entry[] }[];
  messages: Map<string, Message>;
  errors: Map<string | undefined, string>;
  count: number;
  shells: Entry[];
  stops: Set<string>;
  batch: Set<string>;
}
export type Work = Omit<BackgroundIndex, keyof Index> & Index;
export type SampleWork = Omit<SessionWork, keyof Index> & Index & { sample: Sample; response: { params: { idempotency_key: string }; error?: string } | null };
export const CurrentWork = createContext<Work | undefined>(undefined);
export type Event = { type: string; key?: string; error?: string; [name: string]: unknown };
export type State = { work: SampleWork; revision: number; notices: Notice[]; banner: Notice | null; detail: string | null; hold: boolean };
export const useSource = create<State | null>()(() => null);
export const workOf = (session: string) => {
  const w = useSource.getState()?.work;
  return w?.session === session ? w : undefined;
};
