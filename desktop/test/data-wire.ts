import type { PushTiming } from "../src/shared/presence";
// The renderer's data layer against the mock hub in process: the bytes the main process would carry go
// through a queue and arrive a turn later, as over IPC. No network, no timers: `settle()` hands over what is in
// flight, both ways, until nothing is left.

import { concatBytes } from "@agent-bridge/protocol";
import { FrameDecoder } from "@agent-bridge/wire";
import { HttpErrorBodySchema } from "@cove/backend/ops";
import { MOCK_DEFAULTS, MockHub, type ScenarioName } from "@cove/mock-hub";
import * as z from "zod";
import type { LinkClock, LinkTransport } from "../src/renderer/src/data/link";
import type { DomainInfo, DomainView, HubBridge, LinkState, LocalSendNotice } from "../src/shared/bridge";
import { runDetached } from "../src/shared/detached";

export const TOKEN = MOCK_DEFAULTS.defaultToken;

/** A JSON-RPC request as the client sends it. */
const RequestSchema = z.object({ method: z.string(), params: z.unknown() });

/** Yields until everything queued and every promise continuation it set off has run. */
export async function settle(queue: (() => void)[]): Promise<void> {
  let idle = 0;
  while (idle < 3) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const next = queue.shift();
    if (next) {
      idle = 0;
      next();
    } else idle++;
  }
}

/** A clock that moves only when told to; `every` timers run on `advance`. */
export class StepClock implements LinkClock {
  t = 1_000_000;
  readonly #timers = new Set<{ at: number; ms?: number; fn: () => void }>();

  now = () => this.t;

  every = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, ms, fn };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  };

  after = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, fn };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  };

  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.#timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.t = due.at;
      if (due.ms === undefined) this.#timers.delete(due);
      else due.at += due.ms;
      due.fn();
    }
    this.t = end;
  }
}

/** One domain's byte stream between a link and the mock hub: what main's connection is for the renderer. */
export class MockWire {
  readonly hub: MockHub;
  readonly queue: (() => void)[] = [];
  readonly closings: [number, string][] = [];
  /** Methods the client sent, in order (requests only). */
  readonly methods: string[] = [];
  /** The requests the client sent, in order, with their params. */
  readonly requests: { method: string; params: unknown }[] = [];
  /** Links the renderer gave up on (`drop`): main closes them and connects again after its backoff. */
  readonly drops: number[] = [];
  /**
   * Bytes the hub sends in one go arrive in one piece, as one read of the socket brings them: an answer
   * and the terminal frames right behind it reach the engine together.
   */
  coalesce = false;
  #outgoing: Uint8Array[] = [];
  #conn: string | undefined;
  #link = 0;
  #deliver: ((link: number, bytes: Uint8Array) => void) | undefined;
  #state: ((state: LinkState) => void) | undefined;

  constructor(scenarios: readonly ScenarioName[] = []) {
    this.hub = new MockHub({ scenarios: [...scenarios] });
  }

  /** Where bytes from the hub and connection states go. */
  attach(deliver: (link: number, bytes: Uint8Array) => void, state: (state: LinkState) => void): void {
    this.#deliver = deliver;
    this.#state = state;
  }

  get link(): number {
    return this.#link;
  }

  transport(): LinkTransport {
    return {
      send: (link, bytes) => {
        const conn = this.#conn;
        if (link !== this.#link || conn === undefined) return;
        this.#note(bytes);
        this.queue.push(() => this.hub.onClientBytes(conn, bytes));
      },
      closing: (link, reason) => {
        this.closings.push([link, reason]);
      },
      drop: (link) => {
        if (link !== this.#link || this.#conn === undefined) return;
        this.drops.push(link);
        this.drop();
      },
    };
  }

  /** A new connection, as main reports it: `connected` with the next link number. */
  connect(token: string = TOKEN): void {
    this.#close();
    const auth = this.hub.authenticate(new Request("https://hub.invalid/abp", { headers: { authorization: `Bearer ${token}` } }));
    if (!auth.ok) {
      // Main signs out with the 401's error name (api.md §5.1); the body is read a turn later, as over the network.
      runDetached(
        "mock.refused",
        auth.response.json().then((body) => {
          const name = HttpErrorBodySchema.safeParse(body).data?.error.name;
          this.#state?.({ kind: "signed_out", reason: name ?? "invalid_credentials" });
        }),
      );
      return;
    }
    const link = ++this.#link;
    this.#conn = this.hub.openClient(auth.cred, {
      send: (bytes) => {
        if (!this.coalesce) this.queue.push(() => this.#deliver?.(link, bytes));
        else if (this.#outgoing.push(bytes) === 1) this.queue.push(() => this.#deliver?.(link, concatBytes(...this.#outgoing.splice(0))));
      },
      close: () => this.queue.push(() => this.drop()),
    });
    this.#state?.({ kind: "connected", link, addr: "hub.invalid:443" });
  }

  /** The connection is gone (network, hub, or the hub closed it): main goes back to waiting. */
  drop(): void {
    if (this.#conn === undefined) return;
    this.#close();
    this.#state?.({ kind: "waiting", retry_at: 0, error: "unreachable" });
  }

  settle(): Promise<void> {
    return settle(this.queue);
  }

  #close(): void {
    if (this.#conn !== undefined) this.hub.closeClient(this.#conn);
    this.#conn = undefined;
  }

  /** Records each request in the bytes (the engine sends whole frames). */
  #note(bytes: Uint8Array): void {
    for (const frame of new FrameDecoder().push(bytes).frames) {
      const text = new TextDecoder().decode(frame.payload);
      for (const match of text.matchAll(/"method":"([^"]+)"/g)) if (match[1] !== undefined) this.methods.push(match[1]);
      // Terminal frames (on a channel) carry raw bytes; the rest are JSON-RPC.
      if (frame.channel !== 0) continue;
      const message = RequestSchema.safeParse(JSON.parse(text));
      if (message.success) this.requests.push({ method: message.data.method, params: message.data.params });
    }
  }
}

export const HUB_ID = "hub-mock";

export function domainInfo(overrides: Partial<DomainInfo> = {}): DomainInfo {
  return { hub_id: HUB_ID, name: "Mock", addrs: ["hub.invalid:443"], fingerprint: `${"A".repeat(43)}=`, signed_in: true, credential_unreadable: false, ...overrides };
}

/** The main process's half of HubBridge for one domain, over a MockWire; `closing` signs out like main does. */
export class MockBridge implements HubBridge {
  readonly wire: MockWire;
  info: DomainInfo;
  token: string = TOKEN;
  state: LinkState = { kind: "closed" };
  readonly addrs: string[][] = [];
  #frames = new Set<(hubId: string, link: number, bytes: Uint8Array) => void>();
  #states = new Set<(hubId: string, state: LinkState) => void>();

  constructor(wire: MockWire, info: DomainInfo = domainInfo()) {
    this.wire = wire;
    this.info = info;
    wire.attach(
      (link, bytes) => {
        for (const f of this.#frames) f(this.info.hub_id, link, bytes);
      },
      (state) => this.emit(state),
    );
  }

  list = async (): Promise<DomainView[]> => [{ ...this.info, state: this.state }];
  pair = async () => ({ ok: false as const, error: { name: "unreachable" } });
  leave = async () => ({ ok: true as const, value: { revoked: true } });
  uploadFile = async (input: { hub_id: string; name: string; mime: string; bytes: Uint8Array }) => ({
    ok: true as const,
    value: { ref: "mock-ref-1", kind: input.mime.startsWith("image/") ? ("image" as const) : ("file" as const), mime: input.mime, size: input.bytes.byteLength, name: input.name },
  });
  saveFile = async () => ({ ok: true as const, value: true });
  previewFile = async () => ({ ok: true as const, value: true });
  fileApps = async () => null;
  openFile = async () => ({ ok: true as const, value: true });
  cancelFile = () => undefined;
  uploadPluginFolder = async () => ({ ok: true as const, value: null });
  downloadFile = async () => ({ ok: true as const, value: { bytes: Uint8Array.from([1, 2, 3]), mime: "application/octet-stream" } });
  open = () => {
    if (this.state.kind !== "connected" && this.state.kind !== "signed_out") this.wire.connect(this.token);
  };
  close = () => {
    this.wire.drop();
    this.emit({ kind: "closed" });
  };
  send = (_hubId: string, link: number, bytes: Uint8Array) => this.wire.transport().send(link, bytes);
  drop = (_hubId: string, link: number) => this.wire.transport().drop(link);
  setAddrs = (_hubId: string, addrs: string[]) => {
    this.addrs.push(addrs);
  };
  /** Every `setPush` the window made, in order. */
  readonly push: boolean[] = [];
  timing: PushTiming | undefined;
  setPush = (_hubId: string, on: boolean, timing: PushTiming) => {
    this.timing = timing;
    this.push.push(on);
  };
  readonly localNotices: LocalSendNotice[] = [];
  readonly withdrawnLocalNotices: string[] = [];
  showLocalNotice = (notice: LocalSendNotice) => {
    this.localNotices.push(notice);
  };
  withdrawLocalNotices = (ids: readonly string[]) => {
    this.withdrawnLocalNotices.push(...ids);
  };
  closing = (_hubId: string, link: number, reason: string) => {
    this.wire.transport().closing(link, reason);
    if (link === this.wire.link && reason === "credential_revoked") {
      this.wire.drop();
      this.emit({ kind: "signed_out", reason });
    }
  };
  onFrame = (handler: (hubId: string, link: number, bytes: Uint8Array) => void) => {
    this.#frames.add(handler);
    return () => {
      this.#frames.delete(handler);
    };
  };
  onState = (handler: (hubId: string, state: LinkState) => void) => {
    this.#states.add(handler);
    return () => {
      this.#states.delete(handler);
    };
  };

  /** A state as the main process reports it. */
  emit(state: LinkState): void {
    this.state = state;
    for (const s of this.#states) s(this.info.hub_id, state);
  }
}
