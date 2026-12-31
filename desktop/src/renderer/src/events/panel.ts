import type { PluginEvent } from "@cove/backend/ops";
import { create } from "zustand";
import { openDecision } from "../inbox/store";
import type { Module } from "../state";
import { useStore } from "../store";

export interface Source {
  module: Module;
  domain: string;
  plugin: string;
  id: string;
  event?: PluginEvent;
  title: string;
  icon?: string | undefined;
  name?: string | undefined;
  entry?: string | undefined;
  viewing?: string | undefined;
  sent?: string | undefined;
}

export const useEventPanel = create<{ source: Source | undefined }>(() => ({ source: undefined }));
export function showEvent(source: Omit<Source, "module">) {
  const store = useStore.getState();
  openDecision(undefined);
  if (store.module === "inbox" || store.module === "plugins") store.closeBeside();
  useEventPanel.setState({ source: { ...source, module: store.module } });
}
export function dismissEvent() {
  useEventPanel.setState({ source: undefined });
}
