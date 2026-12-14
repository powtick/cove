// An in-memory pair of byte streams and a dialer over them, for terminal host tests that must not touch a
// real socket. Closing one side closes both, like a Unix socket.
import type { ByteStream, ByteStreamDialer } from "../../../src/platform/socket.js";

const noop = (): void => undefined;

export function createBytePair(): [ByteStream, ByteStream] {
  const aData = new Set<(bytes: Uint8Array) => void>();
  const bData = new Set<(bytes: Uint8Array) => void>();
  const aClose = new Set<() => void>();
  const bClose = new Set<() => void>();
  let closed = false;

  const closeBoth = (): void => {
    if (closed) return;
    closed = true;
    for (const listener of aClose) listener();
    for (const listener of bClose) listener();
  };

  const side = (own: Set<(bytes: Uint8Array) => void>, theirs: Set<(bytes: Uint8Array) => void>, closes: Set<() => void>): ByteStream => ({
    write(bytes) {
      if (closed) return;
      for (const listener of theirs) listener(new Uint8Array(bytes));
    },
    close: closeBoth,
    onData(listener) {
      own.add(listener);
      return () => {
        own.delete(listener);
      };
    },
    onClose(listener) {
      if (closed) {
        listener();
        return noop;
      }
      closes.add(listener);
      return () => {
        closes.delete(listener);
      };
    },
  });

  return [side(aData, bData, aClose), side(bData, aData, bClose)];
}

export class FakeByteTransport implements ByteStreamDialer {
  readonly #servers = new Map<string, (stream: ByteStream) => void>();

  listen(path: string, handler: (stream: ByteStream) => void): void {
    this.#servers.set(path, handler);
  }

  stop(path: string): void {
    this.#servers.delete(path);
  }

  async dial(path: string): Promise<ByteStream> {
    const handler = this.#servers.get(path);
    if (handler === undefined) throw Object.assign(new Error(`ENOENT: no fake byte socket at ${path}`), { code: "ENOENT" });
    const [client, server] = createBytePair();
    handler(server);
    return client;
  }
}
