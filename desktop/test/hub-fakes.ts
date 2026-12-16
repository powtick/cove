import { EventEmitter } from "node:events";
import { COVE_API_VERSION } from "@cove/backend/ops";
// Stand-ins for the main process's hub tests: a clock moved by hand, a network that answers as told, and
// the store's file and vault in memory.

import type { Clock, Link } from "../src/main/connection";
import type { ListFile, Vault } from "../src/main/domains";
import type { UploadInput } from "../src/main/files";
import type { AuthInfo, CoveClientInfo, HubTarget, NotifyHandlers, NotifyLink } from "../src/main/http";
import type { HubNet } from "../src/main/hub";
import { NoticeBoard, type NoticeOs, type OsNotice } from "../src/main/notices";
import type { WsHandlers } from "../src/main/ws";
import type { LinkState, NoticeTarget } from "../src/shared/bridge";
import strings from "../src/shared/strings.json";
import { Until } from "./hub-server";

export const HUB = "0190a8f0-0000-7000-8000-000000000001";
export const FP = Buffer.alloc(32, 0xc0).toString("base64");
/** A fingerprint no test key has. */
export const OTHER_FP = Buffer.alloc(32, 0xab).toString("base64");
export const SECRET = "secret-credential-91d2";

export class FakeAutoUpdater extends EventEmitter {
  url = "";
  installs = 0;
  checks = 0;
  getFeedURL() {
    return this.url;
  }
  setFeedURL({ url }: { url: string }) {
    this.url = url;
  }
  checkForUpdates() {
    this.checks++;
    this.emit("checking");
  }
  quitAndInstall() {
    this.installs++;
  }
}

export class FakeClock implements Clock {
  t = 1_000_000;
  readonly #timers: { at: number; fn: () => void; live: boolean }[] = [];

  now = () => this.t;

  after = (ms: number, fn: () => void) => {
    const timer = { at: this.t + ms, fn, live: true };
    this.#timers.push(timer);
    return () => {
      timer.live = false;
    };
  };

  /** Delays of the timers still to run, from now. */
  pending(): number[] {
    return this.#timers.filter((t) => t.live).map((t) => t.at - this.t);
  }

  /** Moves to the earliest timer and runs it; returns how far the clock moved. */
  next(): number {
    const timer = this.#timers.filter((t) => t.live).sort((a, b) => a.at - b.at)[0];
    if (!timer) throw new Error("no timer pending");
    timer.live = false;
    const moved = timer.at - this.t;
    this.t = timer.at;
    timer.fn();
    return moved;
  }
}

export class FakeLink implements Link {
  started = false;
  readonly sent: number[][] = [];
  pings = 0;
  closed: number | undefined;
  readonly #handlers: WsHandlers;

  constructor(
    handlers: WsHandlers,
    readonly changed = new Until(),
  ) {
    this.#handlers = handlers;
  }

  start(): void {
    this.started = true;
  }

  send(bytes: Uint8Array): boolean {
    if (this.closed !== undefined) return false;
    this.sent.push([...bytes]);
    return true;
  }

  ping(): void {
    this.pings++;
  }

  close(code = 1000): void {
    if (this.closed !== undefined) return;
    this.closed = code;
    this.changed.poke();
    this.#handlers.closed({ code });
  }

  /** The hub sends a message. */
  deliver(bytes: number[]): void {
    this.#handlers.activity();
    this.#handlers.message(Uint8Array.from(bytes));
  }

  /** The connection is lost from the far side. */
  drop(): void {
    if (this.closed !== undefined) return;
    this.closed = 1006;
    this.#handlers.closed({ code: 1006 });
  }
}

/** An open GET /notify the test feeds: events in the stream's text, then its end. */
export class FakeNotifyLink implements NotifyLink {
  closed = false;
  #handlers: NotifyHandlers | undefined;

  constructor(readonly changed: Until) {}

  start(handlers: NotifyHandlers): void {
    this.#handlers = handlers;
    this.changed.poke();
  }

  get started(): boolean {
    return this.#handlers !== undefined;
  }

  /** The hub sends `event` with `data` as JSON. */
  event(event: string, data: unknown): void {
    this.text(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  /** The hub sends raw stream text. */
  text(text: string): void {
    if (!this.closed) this.#handlers?.chunk(new TextEncoder().encode(text));
  }

  /** The stream ends from the hub's side. */
  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.#handlers?.closed();
    this.changed.poke();
  }

  close(): void {
    this.end();
  }
}

/** Notification Center, as a list: what shows, what was removed, which were taken over from an earlier run. */
export class FakeNoticeOs implements NoticeOs {
  readonly up = new Map<string, { notice: OsNotice; open: () => void }>();
  readonly log: string[] = [];
  /** What an earlier run left up. */
  readonly earlier = new Set<string>();
  readonly changed = new Until();

  show(notice: OsNotice, open: () => void): void {
    this.log.push(`show ${notice.id}${notice.silent ? " silent" : ""}`);
    this.earlier.delete(notice.id);
    this.up.set(notice.id, { notice, open });
    this.changed.poke();
  }

  adopt(id: string, open: () => void): void {
    if (!this.earlier.delete(id)) return;
    this.log.push(`adopt ${id}`);
    this.up.set(id, { notice: { id, group: "", title: "", body: "", silent: true }, open });
    this.changed.poke();
  }

  remove(id: string): void {
    this.log.push(`remove ${id}`);
    this.earlier.delete(id);
    this.up.delete(id);
    this.changed.poke();
  }

  ids(): string[] {
    return [...this.up.keys()];
  }
}

export const NOTICE_STRINGS = strings.zh;

/** The system notifications over a FakeNoticeOs, with the ids shown kept in memory; `opened` gets every click. */
export function fakeNotices(file = memoryFile()) {
  const os = new FakeNoticeOs();
  const opened: NoticeTarget[] = [];
  const board = new NoticeBoard({ os, file, strings: () => NOTICE_STRINGS, open: (target) => opened.push(target) });
  return { os, file, opened, board };
}

export function info(overrides: Partial<AuthInfo> = {}): AuthInfo {
  return {
    hub_id: HUB,
    domain_name: "Studio",
    hub_version: "0.2.0",
    api: { min: COVE_API_VERSION, max: COVE_API_VERSION },
    min_client: { desktop: "0.1.0", ios: "0.1.0" },
    setup_done: true,
    ...overrides,
  };
}

/** What an address answers: a value, an error, or a promise the test settles. */
type Answer<T> = T | Error | Promise<T>;

/** The network, answering each address as `answers` says; every call is logged. */
export class FakeNet implements HubNet {
  readonly calls: string[] = [];
  readonly links: FakeLink[] = [];
  readonly probes: HubTarget[] = [];
  readonly changed = new Until();
  infoAnswer: (addr: string) => Answer<AuthInfo> = () => info();
  openAnswer: (addr: string) => Answer<true> = () => true;
  notifyAnswer: (addr: string) => Answer<true> = () => true;
  readonly notifyLinks: FakeNotifyLink[] = [];
  pairAnswer: (addr: string, body: { code: string; client: CoveClientInfo }) => Answer<{ credential: string; client_id: string; device_id: string }> = () => ({
    credential: SECRET,
    client_id: "client-1",
    device_id: "device-1",
  });

  async info(target: HubTarget): Promise<AuthInfo> {
    this.probes.push(target);
    this.calls.push(`info ${target.addr}`);
    this.changed.poke();
    return this.#settle(this.infoAnswer(target.addr));
  }

  async open(target: HubTarget, credential: string, handlers: WsHandlers): Promise<Link> {
    this.calls.push(`open ${target.addr} ${credential}`);
    this.changed.poke();
    await this.#settle(this.openAnswer(target.addr));
    const link = new FakeLink(handlers, this.changed);
    this.links.push(link);
    return link;
  }

  readonly posts: { addr: string; credential: string; active: boolean }[] = [];
  async presence(target: HubTarget, credential: string, active: boolean) {
    this.posts.push({ addr: target.addr, credential, active });
    this.changed.poke();
  }

  async notify(target: HubTarget, credential: string): Promise<NotifyLink> {
    this.calls.push(`notify ${target.addr} ${credential}`);
    this.changed.poke();
    await this.#settle(this.notifyAnswer(target.addr));
    const link = new FakeNotifyLink(this.changed);
    this.notifyLinks.push(link);
    this.changed.poke();
    return link;
  }

  async pair(target: HubTarget, body: { code: string; client: CoveClientInfo }) {
    this.calls.push(`pair ${target.addr} ${body.code}`);
    this.changed.poke();
    return this.#settle(this.pairAnswer(target.addr, body));
  }

  async logout(target: HubTarget, credential: string): Promise<void> {
    this.calls.push(`logout ${target.addr} ${credential}`);
  }

  async uploadFile(target: HubTarget, credential: string, input: UploadInput) {
    input.progress?.(input.bytes.length / 2);
    this.calls.push(`upload ${target.addr} ${credential} ${input.name}`);
    return { ref: "ref-1", kind: input.mime.startsWith("image/") ? ("image" as const) : ("file" as const), mime: input.mime, size: input.bytes.byteLength, name: input.name };
  }

  async downloadFile(target: HubTarget, credential: string, ref: string, source?: "workspace") {
    this.calls.push(`${source === "workspace" ? "workspace" : "download"} ${target.addr} ${credential} ${ref}`);
    return { bytes: Uint8Array.from([1, 2, 3]), mime: "application/octet-stream" };
  }

  async #settle<T>(answer: Answer<T>): Promise<T> {
    const value = await answer;
    if (value instanceof Error) throw value;
    return value;
  }
}

export function memoryFile(text: string | null = null): ListFile & { text: string | null } {
  const file = {
    text,
    read: () => file.text,
    write: (t: string) => {
      file.text = t;
    },
  };
  return file;
}

/** Seals by encoding with a marker; enough to show that what is written is not the credential. */
export function fakeVault(available = true): Vault {
  return {
    available: () => available,
    seal: (plain) => `sealed:${Buffer.from(plain).toString("base64")}`,
    open: (sealed) => {
      if (!sealed.startsWith("sealed:")) throw new Error("cannot open");
      return Buffer.from(sealed.slice(7), "base64").toString();
    },
  };
}

/** Records states and frames and pokes `changed` on each. */
export function recorder() {
  const states: LinkState[] = [];
  const frames: { link: number; bytes: number[] }[] = [];
  const changed = new Until();
  return {
    states,
    frames,
    changed,
    last: () => states.at(-1)?.kind,
    state: (s: LinkState) => {
      states.push(s);
      changed.poke();
    },
    frame: (link: number, bytes: Uint8Array) => {
      frames.push({ link, bytes: [...bytes] });
      changed.poke();
    },
  };
}
