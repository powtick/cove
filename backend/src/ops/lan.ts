// The same start rule for a node control socket, a desktop connection and a credential-free probe.
import { LAN_CONNECT_MS } from "../shared/constants.js";

/** Release the relay on the first LAN failure or on timeout. A winner cancels unused attempts before releasing the wait. */
export function waitForLan(after: (ms: number, run: () => void) => () => void) {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  const cancel = after(LAN_CONNECT_MS, resolve);
  return {
    ready: promise,
    release: () => {
      cancel();
      resolve();
    },
  };
}
