import type { OpParams, OpResult } from "@cove/backend/ops";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { ask } from "../plugins/api";
import type { EventContent } from "./EventCard";
import type { Given } from "./panel";
import { sampleDelivery } from "./sample-delivery";
import type { EventStart } from "./start";

type Params = OpParams<"plugin/deliver">;

/**
 * Which events a card hands over: what it showed and no more. Those that wait go up to the latest it had, whether or not
 * the earlier ones were opened. Once handed over they go again only on the receipt the person has seen.
 */
export function eventsOf({ current, receipt }: Pick<EventContent, "current" | "receipt">, given: Given | undefined): Pick<Params, "entry" | "through" | "again" | "events"> {
  if (given) return given.receipt === undefined ? { events: [current.id] } : { again: given.receipt };
  if (current.entry !== undefined) return { entry: current.entry, through: current.id };
  return { events: [current.id], ...(receipt !== undefined && { again: receipt }) };
}

/** Hands events over, and answers with the session they went to and the receipt. */
export async function deliver(domain: string, plugin: string, params: Params, start: EventStart): Promise<OpResult<"plugin/deliver">> {
  const launches = live?.link(domain)?.launches;
  const send = () => ask(domain, "plugin/deliver", params);
  const result = await (launches ? launches.delivery(params.request_id, send) : send());
  return live ? result : sampleDelivery(domain, plugin, params, start.to, start);
}

/** Another device was first: the session the events are with, and that hand-over's receipt. */
export function winnerOf(error: unknown): Given | undefined {
  if (!(error instanceof CoveError) || error.name !== "conflict") return;
  const { session, input_id: receipt } = error.data;
  if (typeof session === "string") return { session, ...(typeof receipt === "string" && { receipt }) };
}

const NO_ANSWER = ["timed_out", "timeout", "connection_lost", "bad_response", "result_unknown"];
/** Whether it was handed over is not known. */
export const isUnanswered = (error: unknown): boolean => error instanceof CoveError && NO_ANSWER.includes(error.name);
