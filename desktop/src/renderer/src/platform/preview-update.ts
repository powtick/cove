// Inert unless a preview explicitly selects a state. Both browser hosts share the same simulated app.
import type { UpdateBridge, UpdateState } from "../../../shared/bridge";

const sampleVersion = "0.2.1";

function sample(query: URLSearchParams): UpdateState {
  const required = query.get("required") === "1";
  const version = sampleVersion;
  switch (query.get("update")) {
    case "available":
      return { kind: "available", version, required };
    case "downloading":
      return { kind: "downloading", version, received: 42, total: 100, required };
    case "preparing":
      return { kind: "preparing", required };
    case "ready":
      return { kind: "ready", version, required };
    case "failed":
      return { kind: "failed", reason: "download", required };
    case "readonly":
      return { kind: "failed", reason: "move_to_applications", required };
    default:
      return { kind: "none", required };
  }
}

export function createPreviewUpdate(search: string): UpdateBridge & { set(state: UpdateState): void } {
  const subscribers = new Set<(state: UpdateState) => void>();
  const query = new URLSearchParams(search);
  let current = sample(query);
  let pairing = query.get("pairing") === "1";

  function set(state: UpdateState): void {
    current = state;
    for (const handler of subscribers) handler(current);
  }

  return {
    set,
    onState(handler) {
      subscribers.add(handler);
      handler(current);
      return () => subscribers.delete(handler);
    },
    async check() {
      return current;
    },
    async dismissPairing() {
      if (!pairing) return;
      pairing = false;
      if (current.kind === "downloading" || current.kind === "preparing" || current.kind === "ready") set({ ...current, required: false });
      else set({ kind: "none", required: false });
    },
    async start() {
      if (current.kind !== "available" && current.kind !== "failed") return;
      const { required } = current;
      const version = current.kind === "available" ? current.version : sampleVersion;
      set({ kind: "downloading", received: 42, total: 100, version, required });
    },
    async install() {
      if (current.kind === "ready") set({ kind: "none", required: false });
    },
  };
}
