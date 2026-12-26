// Signing in, step by step (docs/architecture/plugin-protocol.md §3). The plugin says what a person has to do next; every client
// shows the same step, and whoever answers first moves it on. Kept in memory: after a restart it starts over.
import * as z from "zod";

import { type PluginAccount, PluginAccountSchema, type PluginLogin, type PluginLoginStep, PluginLoginStepSchema } from "../../../ops/index.js";
import { PLUGIN_CALL_TIMEOUT_MS, PLUGIN_LOGIN_TIMEOUT_MS } from "../../../shared/constants.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import type { RpcReply } from "./rpc.js";

const Done = z.object({ kind: z.literal("done"), account: PluginAccountSchema, secrets: z.record(z.string(), z.string()) });
const Reply = z.union([Done, PluginLoginStepSchema]);
export type SignedIn = Pick<z.infer<typeof Done>, "account" | "secrets">;

export interface LoginPorts {
  readonly newId: () => string;
  call(plugin: string, method: string, params: { readonly values?: Record<string, string> }, timeoutMs: number): Promise<RpcReply>;
  cancelled(plugin: string): void;
  changed(plugin: string): void;
  /** Keeps the account; `false` when the plugin belongs to another one. */
  signedIn(plugin: string, account: PluginAccount, secrets: Record<string, string>): Promise<boolean>;
}

interface Session {
  readonly id: string;
  turn: number;
  /** The step a person sees; absent while the plugin works. */
  step?: PluginLoginStep | undefined;
  /** The step last shown, to go back to when its answer was wrong. */
  last?: PluginLoginStep | undefined;
  failure?: "other_account" | "timed_out" | "stopped" | undefined;
  error?: string | undefined;
}

/** The plugin finds out by itself when a person is done: nothing is typed into Cove. */
function waitsForPlugin(step: PluginLoginStep): boolean {
  return step.kind === "qr" || (step.kind === "page" && step.paste === undefined);
}

export class Logins {
  readonly #ports: LoginPorts;
  readonly #sessions = new Map<string, Session>();

  constructor(ports: LoginPorts) {
    this.#ports = ports;
  }

  view(plugin: string): PluginLogin | undefined {
    const session = this.#sessions.get(plugin);
    if (session === undefined) return undefined;
    const { id, turn, step, failure, error } = session;
    return { id, turn, ...(step && { step }), ...(failure && { failure }), ...(error !== undefined && { error }) };
  }

  /** Answers once the first step is there, or it is clear that there is none. */
  async start(plugin: string): Promise<void> {
    if (this.#sessions.has(plugin)) this.#ports.cancelled(plugin);
    const session: Session = { id: this.#ports.newId(), turn: 1 };
    this.#sessions.set(plugin, session);
    await this.#next(plugin, session, "login/start", {}, PLUGIN_CALL_TIMEOUT_MS);
  }

  answer(plugin: string, login: string, turn: number, values: Record<string, string>): Outcome<Promise<void>> {
    const session = this.#sessions.get(plugin);
    if (session === undefined || session.id !== login || session.turn !== turn || session.step === undefined || waitsForPlugin(session.step)) return refuse("expired");
    session.step = undefined;
    session.error = undefined;
    this.#ports.changed(plugin);
    return ok(this.#next(plugin, session, "login/next", { values }, PLUGIN_CALL_TIMEOUT_MS));
  }

  cancel(plugin: string, login: string): void {
    if (this.#sessions.get(plugin)?.id !== login) return;
    this.#sessions.delete(plugin);
    this.#ports.cancelled(plugin);
    this.#ports.changed(plugin);
  }

  /** The plugin restarts or goes: a sign-in under way cannot go on. */
  drop(plugin: string): void {
    this.#sessions.delete(plugin);
  }

  async #next(plugin: string, session: Session, method: string, params: { values?: Record<string, string> }, timeoutMs: number): Promise<void> {
    const reply = await this.#ports.call(plugin, method, params, timeoutMs);
    if (this.#sessions.get(plugin) !== session) return;
    if (!reply.ok) {
      this.#refused(session, reply);
      return this.#ports.changed(plugin);
    }
    const parsed = Reply.safeParse(reply.result);
    if (!parsed.success) this.#refused(session, { ok: false, reason: "refused", message: "the plugin sent a step Cove does not know" });
    else if (parsed.data.kind === "done") return this.#done(plugin, session, parsed.data);
    else this.#show(plugin, session, parsed.data);
    this.#ports.changed(plugin);
  }

  #show(plugin: string, session: Session, step: PluginLoginStep): void {
    session.turn += 1;
    session.step = step;
    session.last = step;
    session.error = undefined;
    if (waitsForPlugin(step)) this.#next(plugin, session, "login/next", {}, PLUGIN_LOGIN_TIMEOUT_MS).catch(() => undefined);
  }

  /** A wrong answer goes back to the step it answered; anything else ends the sign-in. */
  #refused(session: Session, reply: Extract<RpcReply, { ok: false }>): void {
    const again = reply.reason === "refused" && session.last !== undefined && !waitsForPlugin(session.last);
    session.turn += 1;
    session.step = again ? session.last : undefined;
    session.failure = reply.reason === "timeout" ? "timed_out" : reply.reason === "closed" ? "stopped" : undefined;
    session.error = session.failure === undefined ? reply.message : undefined;
  }

  async #done(plugin: string, session: Session, { account, secrets }: SignedIn): Promise<void> {
    const kept = await this.#ports.signedIn(plugin, account, secrets);
    if (this.#sessions.get(plugin) !== session) return;
    if (kept) this.#sessions.delete(plugin);
    else {
      session.turn += 1;
      session.step = undefined;
      session.failure = "other_account";
    }
    this.#ports.changed(plugin);
  }
}
