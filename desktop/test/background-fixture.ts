import { type SessionSnapshot, SessionSnapshotSchema } from "@agent-bridge/protocol";
import samples from "../../design/fixtures/background.json";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { SessionFeed } from "../src/renderer/src/data/feed";
import { startHubData } from "../src/renderer/src/data/hub";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

export const context = { hubId: HUB_ID, deviceName: () => "" };

/** Keep a real subscription envelope. Only the session contents come from the shared transcripts. */
export async function backgroundFixture() {
  const wire = new MockWire();
  const runtime = startHubData({ bridge: new MockBridge(wire, domainInfo()), clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  const feed = new SessionFeed(runtime);
  runtime.onEngine((hubId, output) => feed.onEngine(hubId, output));
  await runtime.refresh();
  await wire.settle();
  feed.open(HUB_ID, "0190a8f0-0000-7000-8000-000000000204");
  await wire.settle();
  const initial = feed.store.getState().snapshot;
  if (!initial) throw new Error("missing subscription");
  const snapshot = (source: keyof typeof samples = "claude"): SessionSnapshot => {
    const { state, capabilities, turns, items, interactions } = samples[source];
    return SessionSnapshotSchema.parse({ ...initial, session: { ...initial.session, state, capabilities }, turns, items, interactions });
  };
  return { wire, runtime, feed, snapshot };
}
