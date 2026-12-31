import type { OpParams, PluginEvent } from "@cove/backend/ops";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { ask } from "../plugins/api";
import type { Matter } from "../shared";
import type { Destination } from "./destinations";
import { sampleDelivery } from "./sample-delivery";
import type { Start } from "./start";

interface Delivery {
  readonly domain: string;
  readonly plugin: string;
  readonly current: PluginEvent;
  /** What waits in the inbox with it: all of that goes, as far as the card showed it. */
  readonly matter: Matter | undefined;
  readonly entry: string | undefined;
  readonly target: OpParams<"plugin/deliver">["target"];
  readonly text: string;
  readonly request: string;
  readonly to: Destination;
  readonly start: Start;
}

/** Those that wait with an event, itself first, without any that came after it. */
async function waitingWith(domain: string, plugin: string, entry: string, current: PluginEvent): Promise<PluginEvent[]> {
  const events: PluginEvent[] = [];
  let after: string | undefined;
  do {
    const page = await ask(domain, "plugin/events", { plugin, entry, after });
    events.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  const from = events.findIndex((event) => event.id === current.id);
  return from < 0 ? [current] : events.slice(from);
}

/** Hands an event over, with those that wait with it, and answers with the session they went to. */
export async function deliver({ domain, plugin, current, matter, entry, target, text, request, to, start }: Delivery): Promise<string> {
  const events = matter && entry !== undefined ? await waitingWith(domain, plugin, entry, current) : [current];
  const membership = matter && entry !== undefined ? { entry, version: matter.version } : {};
  const send = () => ask(domain, "plugin/deliver", { request_id: request, events: events.map((event) => event.id), target, text, ...membership });
  const launches = live?.link(domain)?.launches;
  const { session } = await (launches ? launches.delivery(request, send) : send());
  return live ? session : sampleDelivery(domain, to, start, events, text);
}

/** Another device was first: the session the events are with. */
export function winnerOf(error: unknown): string | undefined {
  if (error instanceof CoveError && error.name === "conflict" && typeof error.data.session === "string") return error.data.session;
}

const NO_ANSWER = ["timed_out", "timeout", "connection_lost", "bad_response", "result_unknown"];
/** Whether it was handed over is not known. */
export const isUnanswered = (error: unknown): boolean => error instanceof CoveError && NO_ANSWER.includes(error.name);
