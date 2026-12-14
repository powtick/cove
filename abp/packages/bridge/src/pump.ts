/**
 * Carries an engine's outputs out in lanes, for the bridge's driver and the
 * aggregator's: what runs after what, frames that wait for stores, store
 * failures, write batches, backpressure and the engine's answers. The
 * driver says where each output goes ({@link Route}) and how to carry it
 * out; the pump decides when.
 */
/** Where one output goes. */
export type Route =
  /** Carried out at once, before anything queued (a notice, an answer to a hook). */
  | { readonly kind: "now" }
  /** Started at once, after nothing, and awaited like the rest. */
  | { readonly kind: "free" }
  /**
   * After everything queued on `lane` before it. With `after`, it first
   * waits until that session's stores queued before it are carried out, and
   * is dropped when one of the session's stores failed since it was queued.
   */
  | { readonly kind: "lane"; readonly lane: string; readonly after?: string }
  /**
   * To a client connection: like `lane`, and counted towards the
   * connection's drain. `frame` when it sends bytes (a close does not).
   */
  | { readonly kind: "client"; readonly conn: string; readonly lane: string; readonly after?: string; readonly frame: boolean }
  /**
   * On the session's store lane. A `write` joins the session's other writes
   * of the same step in one `writeBatch` when the store takes batches; one
   * that `follows` is carried out after the writes of the step queued so far
   * without ending their batch; anything else ends the batch.
   */
  | { readonly kind: "store"; readonly session: string; readonly write?: boolean; readonly follows?: boolean };

/** Hands the outputs the engine answered with (to a result, a failure, a drain) to the pump. */
export type Answer<O> = (outputs: readonly O[]) => void;

/** What a driver tells its pump. */
export interface PumpDriver<O> {
  route(output: O): Route;
  /**
   * Carries out one output; throwing (or rejecting) is a failure. A result
   * goes to the engine and what it answers to `answer`, in the same step, so
   * that answers are queued in the order the engine gave them. Return
   * nothing when done at once.
   */
  perform(output: O, answer: Answer<O>): Promise<void> | void;
  /** An output other than a store write failed: report it. */
  failed(output: O, reason: string): void;
  /**
   * Store writes of a session failed (`batched`: in one `writeBatch`, none of
   * them stored): report it and tell the engine, passing what it answers.
   */
  storeFailed(session: string, writes: readonly O[], reason: string, batched: boolean, answer: Answer<O>): void;
  /** A client connection's queue emptied after sending: tell the engine. */
  drained(conn: string, answer: Answer<O>): void;
  /** Carries out a session's writes in one transaction; absent when the store takes no batches. */
  readonly writeBatch?: ((session: string, writes: readonly O[]) => Promise<void>) | undefined;
}

/** The writes of one session in one step, and what follows them. */
interface Batch<O> {
  readonly session: string;
  readonly writes: O[];
  readonly follows: O[];
}

/** One step's outputs on their way: the lane tasks, what they led to, the open batches. */
interface Step<O> {
  readonly tasks: Promise<unknown>[];
  readonly followUps: Promise<void>[];
  readonly batches: Map<string, Batch<O>> | undefined;
}

/** What a frame that carries stored state waits for, and how many of its session's stores had failed when it was queued. */
interface Dependency {
  readonly session: string;
  readonly barrier: Promise<void> | undefined;
  readonly failedBefore: number;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The lane of a session's stores. */
export const storeLane = (session: string): string => `session:${session}`;

/**
 * Runs outputs in lanes. Each lane carries out one output at a time, in the
 * order the engine produced them; lanes run independently of each other.
 *
 * - A frame that carries stored state (a route with `after`) waits until
 *   its session's store lane carried out everything queued before it, and is
 *   dropped when one of the session's stores failed in the meantime, in its
 *   own step or any other: nothing reaches a client before it is stored. The
 *   engine hears of the failure at once, so what it produces afterwards
 *   knows about it.
 * - With batches, a session's writes of one step go to the store together.
 * - When a connection's queue empties after it sent something, the engine
 *   hears it drained (backpressure).
 * - What the engine answers to a result is queued as a new step; the promise
 *   a step returns waits for those too.
 */
export class OutputPump<O> {
  readonly #driver: PumpDriver<O>;
  /** Tail of each lane. */
  readonly #lanes = new Map<string, Promise<void>>();
  /** Every task not finished yet, for {@link idle}. */
  readonly #inflight = new Set<Promise<unknown>>();
  /** Client outputs queued and not yet carried out, per connection, and whether a frame was sent since the last drain. */
  readonly #sending = new Map<string, { pending: number; sent: boolean }>();
  /** Store failures per session so far: a frame queued before one is not sent, whatever step it came from. */
  readonly #storeFailures = new Map<string, number>();

  constructor(driver: PumpDriver<O>) {
    this.#driver = driver;
  }

  /** Queues one step's outputs; resolves once they, and what the engine answered to them, are carried out. */
  submit(outputs: readonly O[]): Promise<void> {
    const step: Step<O> = { tasks: [], followUps: [], batches: this.#driver.writeBatch ? new Map() : undefined };
    for (const o of outputs) {
      const route = this.#driver.route(o);
      switch (route.kind) {
        case "now":
          void this.#run(o, step);
          break;
        case "free":
          step.tasks.push(this.#track(Promise.resolve(this.#run(o, step))));
          break;
        case "lane": {
          const dependency = this.#dependency(route.after);
          step.tasks.push(
            this.#enqueue(route.lane, async () => {
              await dependency?.barrier;
              if (this.#dropped(dependency)) return;
              await this.#run(o, step);
            }),
          );
          break;
        }
        case "client":
          this.#client(o, route, step);
          break;
        case "store":
          this.#store(o, route, step);
          break;
      }
    }
    return Promise.all(step.tasks).then(async () => {
      for (let i = 0; i < step.followUps.length; i++) await step.followUps[i];
    });
  }

  /** Resolves once every output, including what the engine answered to them, has been carried out. */
  async idle(): Promise<void> {
    while (this.#inflight.size > 0) await Promise.allSettled([...this.#inflight]);
  }

  #client(o: O, route: Extract<Route, { kind: "client" }>, step: Step<O>): void {
    const dependency = this.#dependency(route.after);
    const sending = this.#sendingTo(route.conn);
    sending.pending++;
    step.tasks.push(
      this.#enqueue(route.lane, async () => {
        try {
          await dependency?.barrier;
          // Not stored, so not sent: a store of the session failed since it was queued.
          if (this.#dropped(dependency)) return;
          if ((await this.#run(o, step)) && route.frame) sending.sent = true;
        } finally {
          if (--sending.pending === 0) this.#drained(route.conn, sending, step);
        }
      }),
    );
  }

  #store(o: O, route: Extract<Route, { kind: "store" }>, step: Step<O>): void {
    const { session } = route;
    const batches = step.batches;
    if (batches && route.write) {
      let batch = batches.get(session);
      if (!batch) {
        const created: Batch<O> = { session, writes: [], follows: [] };
        batch = created;
        batches.set(session, created);
        step.tasks.push(this.#enqueue(storeLane(session), () => this.#runBatch(created, step)));
      }
      batch.writes.push(o);
      return;
    }
    const batch = batches?.get(session);
    if (batch && route.follows) return void batch.follows.push(o);
    // Anything else on the session's lane keeps its place after the writes before it.
    if (batch) batches!.delete(session);
    step.tasks.push(this.#enqueue(storeLane(session), async () => void (await this.#run(o, step, route.write ? session : undefined))));
  }

  /**
   * Carries out one output: true when it worked. A failure is reported; for a
   * store write (`write` names its session) the session's frames queued
   * before it are dropped and the engine hears it. Done at once when the
   * driver did it at once.
   */
  #run(o: O, step: Step<O>, write?: string): Promise<boolean> | boolean {
    const fail = (error: unknown): false => {
      const reason = messageOf(error);
      if (write !== undefined) this.#storeFailed(write, [o], reason, false, step);
      else this.#driver.failed(o, reason);
      return false;
    };
    let done: Promise<void> | void;
    try {
      done = this.#driver.perform(o, this.#answer(step));
    } catch (error) {
      return fail(error);
    }
    return done === undefined ? true : done.then(() => true, fail);
  }

  /** Carries out a session's writes of one step in one batch, then what follows them. */
  async #runBatch(batch: Batch<O>, step: Step<O>): Promise<void> {
    try {
      await this.#driver.writeBatch!(batch.session, batch.writes);
    } catch (error) {
      this.#storeFailed(batch.session, batch.writes, messageOf(error), true, step);
    }
    for (const o of batch.follows) {
      const done = this.#run(o, step);
      if (done !== true && done !== false) await done;
    }
  }

  #storeFailed(session: string, writes: readonly O[], reason: string, batched: boolean, step: Step<O>): void {
    this.#storeFailures.set(session, (this.#storeFailures.get(session) ?? 0) + 1);
    this.#driver.storeFailed(session, writes, reason, batched, this.#answer(step));
  }

  /** Queues what the engine answered as a step of its own, which the current one waits for. */
  #answer(step: Step<O>): Answer<O> {
    return (outputs) => {
      if (outputs.length > 0) step.followUps.push(this.submit(outputs));
    };
  }

  #dependency(session: string | undefined): Dependency | undefined {
    if (session === undefined) return undefined;
    return { session, barrier: this.#lanes.get(storeLane(session)), failedBefore: this.#storeFailures.get(session) ?? 0 };
  }

  /**
   * Whether an output that waited for its session's stores must be dropped:
   * one of them failed since it was queued. (Stores fail only on their lane,
   * after the step that queued the output, so the count catches failures of
   * its own step as well as of any other.)
   */
  #dropped(dependency: Dependency | undefined): boolean {
    return dependency !== undefined && (this.#storeFailures.get(dependency.session) ?? 0) !== dependency.failedBefore;
  }

  #sendingTo(conn: string): { pending: number; sent: boolean } {
    let sending = this.#sending.get(conn);
    if (!sending) {
      sending = { pending: 0, sent: false };
      this.#sending.set(conn, sending);
    }
    return sending;
  }

  /** A connection's queue emptied: the engine hears it if a frame was sent, and resumes a client it paused for backpressure. */
  #drained(conn: string, sending: { pending: number; sent: boolean }, step: Step<O>): void {
    if (this.#sending.get(conn) === sending) this.#sending.delete(conn);
    if (sending.sent) this.#driver.drained(conn, this.#answer(step));
  }

  #track<T>(promise: Promise<T>): Promise<T> {
    this.#inflight.add(promise);
    const done = () => void this.#inflight.delete(promise);
    promise.then(done, done);
    return promise;
  }

  /** Runs `task` after everything queued on `lane` before it. */
  #enqueue(lane: string, task: () => Promise<void>): Promise<void> {
    const run = (this.#lanes.get(lane) ?? Promise.resolve()).then(task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.#lanes.set(lane, tail);
    void tail.then(() => {
      if (this.#lanes.get(lane) === tail) this.#lanes.delete(lane);
    });
    return this.#track(tail);
  }
}
