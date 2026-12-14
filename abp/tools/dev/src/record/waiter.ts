// Waiting for conditions without fixed sleeps: every wait is a check that
// runs again whenever the recorder is poked (output, hooks, file changes,
// the poll), and fails with a description after its timeout.

/** Waits for conditions, re-checked whenever something happened. */
export class Waiter {
  readonly #waiting = new Set<() => void>();
  poke(): void {
    // Deleting the current entry while iterating a Set is safe.
    for (const w of this.#waiting) w();
  }
  until(what: string, check: () => boolean, timeoutMs: number, onTimeout: () => string): Promise<void> {
    return new Promise((resolve, reject) => {
      const done = () => {
        let ok = false;
        try {
          ok = check();
        } catch (error) {
          this.#waiting.delete(done);
          clearTimeout(timer);
          reject(error);
          return;
        }
        if (!ok) return;
        this.#waiting.delete(done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#waiting.delete(done);
        reject(new Error(`timed out after ${timeoutMs} ms waiting for ${what}\n${onTimeout()}`));
      }, timeoutMs);
      this.#waiting.add(done);
      done();
    });
  }
}
