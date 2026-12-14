// What the device module reads from the settings sample (or the hub data in its shape, data/view.ts): the
// hub's settings, what a node reports, and which domains light the device module's red dot. The words and
// numbers both ends write are design/fixtures/devices.js's.

import { useMemo } from "react";
import { resourceThresholdsFor } from "../data/device-web";
import { useT } from "../i18n";
import { useSettings } from "../settings/store";
import { deviceData, devicesInError, relativeTime } from "../shared";
import { useStore } from "../store";
import { useDevices } from "./store";

export type Backup = { at: string; result: string; size?: string; reason?: string };

export type Hub = {
  address: string;
  addrs?: string[];
  fingerprint: string;
  pin: string;
  hub: { device: string; runtime: "docker" | "direct" };
  hub_version: string;
  available?: string;
  check_failed?: boolean;
  attachment_limit: number;
  /** How the recovery key was made; unknown until the hub says. */
  recovery?: "passphrase" | "random";
  backup: { daily: boolean; keep_days: number; keep_weeks: number; location: string; running?: boolean; last?: Backup };
};

/** One agent on a node. `logged_in` null: the node cannot tell (only “Sign In” is offered). */
export type AgentInfo = { agent: string; id?: string; name?: string; installed?: boolean; version: string; logged_in: boolean | null };

/** What a node reports about itself (the device's own facts are in `devices`). */
export type MachineInfo = { node: string; last_seen?: string; agents: AgentInfo[] };

/** A small neutral tag (This device). */
export const TAG = "flex h-tag shrink-0 items-center rounded-tag bg-fill2 px-1 text-caption text-text2";

export const hubsOf = (data: { domains: unknown }) => data.domains as Record<string, Hub>;
export const machinesOf = (data: { machines: unknown }) => data.machines as Record<string, MachineInfo>;

/** A moment in words, in the snapshot's own now and time zone. */
export function useWhen() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const snap = useStore((s) => s.snap);
  return (iso: string) => relativeTime(iso, snap.now, lang, t, snap.time_zone);
}

/** The settings sample as the device rules read it. */
export function useDeviceData() {
  return deviceData(useSettings((s) => s.data));
}

/**
 * The domains whose device module is in error (modules §4“status”): a failed backup, an online device's memory
 * or disk at the critical tier, or an update round that ended with failures. A domain that cannot be used
 * never is (its states are not known).
 */
export function useDevicesInError(): ReadonlySet<string> {
  const snap = useStore((s) => s.snap);
  const data = useDeviceData();
  const rounds = useDevices((s) => s.rounds);
  return useMemo(() => {
    const red = new Set<string>();
    for (const d of snap.domains) {
      if (d.hub) continue;
      if (devicesInError(snap, data, d.id, resourceThresholdsFor(d.id)) || (rounds[d.id]?.failed ?? 0) > 0) red.add(d.id);
    }
    return red;
  }, [snap, data, rounds]);
}
