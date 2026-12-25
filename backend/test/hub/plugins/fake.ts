// A plugin in memory: what it answers is a function, and the test decides when it speaks, fails or ends.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

import type { ChildEvents, ChildProcess, ChildSpec, SpawnChild } from "../../../src/platform/child.js";

/** A result, an error message, or `undefined` to leave the request unanswered. */
export type Answer = { readonly result: JsonValue } | { readonly error: string; readonly code?: number } | undefined;
export type Behaviour = (method: string, params: JsonObject) => Answer | Promise<Answer>;

export const answered = (result: JsonValue = {}): Answer => ({ result });
/** Answers what every plugin has to; the rest is the test's. */
export const obliging =
  (more: Behaviour = () => ({ error: "unsupported", code: -32601 })): Behaviour =>
  (method, params) =>
    ["initialize", "events/start", "ping"].includes(method) ? answered() : more(method, params);

export class FakeChild implements ChildProcess {
  readonly received: { readonly method: string; readonly params: JsonObject }[] = [];
  readonly signals: string[] = [];
  #ended = false;
  #next = 1000;
  readonly #replies = new Map<number, (reply: JsonObject) => void>();

  constructor(
    readonly spec: ChildSpec,
    readonly events: ChildEvents,
    private readonly behaviour: Behaviour,
    /** Whether it ends when it is asked to. */
    private readonly obedient: boolean,
  ) {}

  send(line: string): void {
    const message: unknown = JSON.parse(line);
    if (!isJsonObject(message) || this.#ended) return;
    if (typeof message.method !== "string") return this.#replies.get(Number(message.id))?.(message);
    const params = isJsonObject(message.params) ? message.params : {};
    this.received.push({ method: message.method, params });
    if (message.id === undefined) return;
    Promise.resolve(this.behaviour(message.method, params))
      .then((answer) => {
        if (answer === undefined) return;
        this.line({ id: message.id ?? null, ...("result" in answer ? { result: answer.result } : { error: { code: answer.code ?? -32000, message: answer.error } }) });
      })
      .catch(() => undefined);
  }

  line(message: JsonObject): void {
    if (!this.#ended) this.events.line(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  /** A request of the plugin's to Cove, with Cove's whole reply. */
  request(method: string, params: JsonObject): Promise<JsonObject> {
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#replies.set(id, resolve);
      this.line({ id, method, params });
    });
  }

  notify(method: string, params: JsonObject): void {
    this.line({ method, params });
  }

  end(): void {
    if (this.obedient) this.exit(0);
  }

  kill(signal: "SIGTERM" | "SIGKILL"): void {
    this.signals.push(signal);
    if (signal === "SIGKILL") this.exit(137);
  }

  exit(code: number): void {
    if (this.#ended) return;
    this.#ended = true;
    this.events.exit(code);
  }

  methods(): string[] {
    return this.received.map((one) => one.method);
  }

  paramsOf(method: string): JsonObject | undefined {
    return this.received.find((one) => one.method === method)?.params;
  }
}

export class FakePlugins {
  readonly children: FakeChild[] = [];
  behaviour: Behaviour = obliging();
  obedient = true;

  readonly spawn: SpawnChild = (spec, events) => {
    const child = new FakeChild(spec, events, (method, params) => this.behaviour(method, params), this.obedient);
    this.children.push(child);
    return child;
  };

  get last(): FakeChild {
    const child = this.children.at(-1);
    if (child === undefined) throw new Error("no plugin was started");
    return child;
  }
}

/** Lets everything that is only waiting for promises happen. */
export async function settled(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
