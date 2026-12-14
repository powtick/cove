// A client over a real WebSocket for the dev tool's end-to-end tests, and a
// waiter that re-checks a condition whenever something arrived.
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import type { Command, JsonValue } from "@agent-bridge/protocol";

/** Waits until `check` holds, re-checking whenever `poke` is called. Fails after `timeoutMs`. */
export class Waiter {
  #waiting = new Set<() => void>();
  poke(): void {
    for (const w of [...this.#waiting]) w();
  }
  until(what: string, check: () => boolean, timeoutMs = 10_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        if (!check()) return;
        this.#waiting.delete(done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(done);
        reject(new Error(`timed out waiting for ${what}`));
      }, timeoutMs);
      this.#waiting.add(done);
      done();
    });
  }
}

/** A client: ClientEngine over a WebSocket. */
export async function connect(url: string, waiter: Waiter, options: { allowResync?: boolean } = {}) {
  const engine = new ClientEngine();
  engine.tick(Date.now());
  const responses = new Map<number | string, ClientOutput & { type: "response" }>();
  const terminal: Uint8Array[] = [];
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const handle = (outputs: ClientOutput[]) => {
    for (const out of outputs) {
      if (out.type === "send") ws.send(out.bytes);
      else if (out.type === "response") responses.set(out.request, out);
      else if (out.type === "terminal") terminal.push(out.bytes);
      else if (out.type === "fatal" || out.type === "protocol_error" || (out.type === "resync" && !options.allowResync)) throw new Error(`client: ${JSON.stringify(out)}`);
    }
    waiter.poke();
  };
  ws.onmessage = (e) => handle(engine.onBytes(new Uint8Array(e.data as ArrayBuffer)));
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("WebSocket failed"));
  });
  /** Sends a request and resolves with its result (or rejects with its error). */
  const call = async (command: Command): Promise<JsonValue> => {
    const sent = engine.command(command);
    const id = sent.find((o) => o.type === "send")!.request!;
    handle(sent);
    await waiter.until(`a response to ${command.method}`, () => responses.has(id));
    const outcome = responses.get(id)!.outcome;
    if (!outcome.ok) throw new Error(`${command.method}: ${JSON.stringify(outcome.error)}`);
    return outcome.value;
  };
  return { engine, call, terminal, close: () => ws.close() };
}
