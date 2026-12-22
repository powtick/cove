// A setup terminal in the device drawer (modules §4): attached on its own over the domain's link, without a session
// page or a subscription, for as long as it is on screen. It goes on running on the node when it is not.

import type { ClientOutput } from "@agent-bridge/client";
import type { Command, JsonValue } from "@agent-bridge/protocol";
import type { TerminalDisplay } from "@cove/backend/ops";
import { TerminalLog } from "./terminal-log";

/** What a terminal on screen needs of the program behind it: keys and a size out, the screen in. */
export interface TerminalSource {
  type(bytes: Uint8Array): void;
  resize(cols: number, rows: number, display: TerminalDisplay): void;
  /** Calls `screen` with everything since the last picture, then with what comes; returns the unsubscribe. */
  onScreen(screen: (bytes: Uint8Array) => void): () => void;
}

interface Connections {
  readonly domains: Readonly<Record<string, { readonly ready: boolean }>>;
}

/** What it needs of the hub data (hub.ts). */
export interface SetupTerminalHost {
  link(hubId: string):
    | {
        readonly ready: boolean;
        readonly engine: { terminalChannel(session: string): number | undefined } | undefined;
        command(command: Command): Promise<JsonValue>;
        terminalInput(channel: number, bytes: Uint8Array): void;
      }
    | undefined;
  onEngine(listener: (hubId: string, output: ClientOutput) => void): () => void;
  readonly store: { subscribe(listener: (now: Connections, before: Connections) => void): () => void };
}

const encoder = new TextEncoder();
/** A pasted code is one line of text: nothing in it may press a key. */
const CONTROL = /[\x00-\x1f\x7f]/g;

export class SetupTerminal implements TerminalSource {
  readonly #host: SetupTerminalHost;
  readonly #hub: string;
  readonly #session: string;
  readonly #screens = new Set<(bytes: Uint8Array) => void>();
  readonly #log = new TerminalLog();
  #off: readonly (() => void)[] = [];
  /** The size last asked for on this attachment. */
  #size: string | undefined;
  #drawn = false;

  constructor(host: SetupTerminalHost, hub: string, session: string) {
    this.#host = host;
    this.#hub = hub;
    this.#session = session;
  }

  /** Whether anything of the terminal ever came. One that ended before it was attached never shows. */
  get drawn(): boolean {
    return this.#drawn;
  }

  /** Attaches now and whenever the hub is back, until closed. */
  open(): () => void {
    this.#off = [
      this.#host.onEngine((hub, output) => {
        if (hub === this.#hub) this.#engine(output);
      }),
      this.#host.store.subscribe((now, before) => {
        if (now.domains[this.#hub]?.ready && !before.domains[this.#hub]?.ready) this.#attach();
      }),
    ];
    this.#attach();
    return () => this.#close();
  }

  type(bytes: Uint8Array): void {
    const link = this.#host.link(this.#hub);
    const channel = link?.engine?.terminalChannel(this.#session);
    if (link && channel !== undefined) link.terminalInput(channel, bytes);
  }

  /**
   * Types a code from the sign-in page, then Return, as two writes: a prompt may take one that ends in Return for a
   * paste. False when nothing was typed, as the terminal is not attached.
   */
  submit(code: string): boolean {
    if (this.#host.link(this.#hub)?.engine?.terminalChannel(this.#session) === undefined) return false;
    this.type(encoder.encode(code.trim().replace(CONTROL, "")));
    this.type(encoder.encode("\r"));
    return true;
  }

  resize(cols: number, rows: number, display: TerminalDisplay): void {
    const link = this.#host.link(this.#hub);
    const params = { session: this.#session, cols, rows, display };
    const size = JSON.stringify(params);
    if (!link?.ready || size === this.#size) return;
    const first = this.#size === undefined;
    this.#size = size;
    // Only the first one takes the size: after that, another client that took it keeps it.
    link.command(first ? { method: "terminal/take_control", params } : { method: "terminal/resize", params }).catch(() => undefined);
  }

  onScreen(screen: (bytes: Uint8Array) => void): () => void {
    this.#screens.add(screen);
    for (const bytes of this.#log.frames ?? []) screen(bytes);
    return () => this.#screens.delete(screen);
  }

  #attach(): void {
    const link = this.#host.link(this.#hub);
    if (!link?.ready) return;
    this.#size = undefined;
    // Once it has ended there is nothing to attach to, and the last picture stays.
    link.command({ method: "terminal/attach", params: { session: this.#session } }).catch(() => undefined);
  }

  #engine(output: ClientOutput): void {
    if (output.type !== "terminal" || this.#host.link(this.#hub)?.engine?.terminalChannel(this.#session) !== output.channel) return;
    this.#drawn = true;
    this.#log.add(output.channel, output.bytes);
    for (const screen of this.#screens) screen(output.bytes);
  }

  #close(): void {
    for (const off of this.#off) off();
    this.#off = [];
    const link = this.#host.link(this.#hub);
    if (link?.engine?.terminalChannel(this.#session) !== undefined) link.command({ method: "terminal/detach", params: { session: this.#session } }).catch(() => undefined);
  }
}
