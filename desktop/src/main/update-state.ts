// The address and integrity metadata stay in main. Version selection is independent of arrival order.
import type { LatestClient } from "@cove/backend/ops";
import { compareVersions } from "@cove/backend/release";
import type { UpdateState } from "../shared/bridge";
import type { HubTarget } from "./http";

export type DesktopRelease = NonNullable<LatestClient["desktop"]>;
export interface UpdateSource {
  readonly hubId: string;
  readonly target: HubTarget;
  readonly required: boolean;
  readonly release: DesktopRelease | undefined;
}

export interface Offer {
  readonly target: HubTarget;
  readonly release: DesktopRelease;
}

export function selectUpdate(installed: string, enabled: boolean, sources: Iterable<UpdateSource>, currentHubId?: string) {
  let offer: Offer | undefined;
  let required = false;
  if (enabled) {
    for (const source of sources) {
      required ||= source.required;
      const { release, target } = source;
      if (!release || compareVersions(release.version, installed) <= 0) continue;
      const order = offer ? compareVersions(release.version, offer.release.version) : 1;
      if (order > 0 || (order === 0 && source.hubId === currentHubId)) offer = { target, release };
    }
  }
  return { offer, required };
}

export type UpdateStep = Exclude<UpdateState, { kind: "none" | "available" }>;

export function updateState(selection: ReturnType<typeof selectUpdate>, step?: UpdateStep): UpdateState {
  const { required, offer } = selection;
  if (step && (step.kind !== "failed" || offer)) return { ...step, required };
  return offer ? { kind: "available", version: offer.release.version, required } : { kind: "none", required };
}

export function afterDownload(release: DesktopRelease, received: number, sha256: string, required: boolean): UpdateStep {
  return received === release.size && sha256 === release.sha256 ? { kind: "preparing", required } : { kind: "failed", reason: "integrity", required };
}
