import { useEffect, useState } from "react";
import { create } from "zustand";
import { live } from "../data/live";
import { type Agent, loadSettings, PAIR_OUTCOMES, type PairOutcome, type SettingsData } from "../shared";
import { useStore } from "../store";
import { type Appearance, type Language, readPreferences, savePreferences } from "./preferences";

export type { Appearance, Language } from "./preferences";

/** This window's own device in the sample: the MacBook Pro (a node in Workshop, a client of both domains). */
export const THIS_DEVICE = "mbp";

/** This window's own devices: the sample's, or in the App the row each domain keeps of it (data/screens.ts). */
let thisDevices: ReadonlySet<string> = new Set([THIS_DEVICE]);

export const isThisDevice = (id: string): boolean => thisDevices.has(id);

export function setThisDevices(ids: ReadonlySet<string>): void {
  thisDevices = ids;
}

/**
 * The App's own settings (modules §3) and the settings sample (design/fixtures/settings.json, or the hub
 * data in its shape): appearance, language, the new session's defaults and notifications.
 */
interface SettingsState {
  data: SettingsData;
  appearance: Appearance;
  language: Language;
  agent: Agent | "last";
  notify: { needsYou: boolean; done: boolean; error: boolean; sound: boolean };
  /** A `cove://connect?…` link the OS handed in, waiting for the screen that pairs with it. */
  pendingLink: string | null;
  /** Dev panel: what the sample's hub answers a pairing with (`?pair=`); the App asks the real hub. */
  pairOutcome: PairOutcome;
  set(patch: Partial<SettingsState>): void;
}

const fresh = () => {
  const { dataset, lang } = useStore.getState();
  return { data: loadSettings(dataset, lang), pendingLink: null };
};

export const useSettings = create<SettingsState>()((set) => ({
  ...fresh(),
  ...(live ? readPreferences(localStorage) : { appearance: "system" as const, language: "system" as const }),
  agent: "last",
  notify: { needsYou: true, done: true, error: true, sound: true },
  pairOutcome: PAIR_OUTCOMES.find((o) => o === new URLSearchParams(location.search).get("pair")) ?? "ok",
  set: (patch) => set(patch),
}));

if (live) {
  useSettings.subscribe((s, prev) => {
    if (s.appearance !== prev.appearance || s.language !== prev.language) savePreferences(localStorage, s);
  });
}

// The samples follow the language; the App's data is the hub's (data/screens.ts).
useStore.subscribe((s, prev) => {
  if (!live && (s.dataset !== prev.dataset || s.lang !== prev.lang)) useSettings.setState(fresh());
});

/** A `cove://connect?…` link the OS handed in, taken once by the form that connects with it. */
export function usePendingLink(): { readonly link: string | null; readonly clear: () => void } {
  const pending = useSettings((s) => s.pendingLink);
  const [incoming, setIncoming] = useState<string | null>(null);
  useEffect(() => {
    if (!pending) return;
    setIncoming(pending);
    useSettings.setState({ pendingLink: null });
  }, [pending]);
  return { link: incoming, clear: () => setIncoming(null) };
}
