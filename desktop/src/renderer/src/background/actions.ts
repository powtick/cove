import { runDetached } from "../../../shared/detached";
import { background } from "../data/live";
import { dispatchSample } from "./sample";
import type { Work } from "./state";

export function stop(work: Work, id?: string) {
  const key = crypto.randomUUID();
  if (background) return runDetached("background.stop", background.stop(work, id, key));
  dispatchSample(work.stop(id, key), { type: "stop", id, all: !id, status: "cancelled" });
}

export function message(work: Work, agent: string, text: string, key: string = crypto.randomUUID()) {
  if (background) return runDetached("background.message", background.send(work, agent, text.trim(), key, new Date().toISOString()));
  dispatchSample(work.message(agent, text.trim(), key), { type: "delivery", agent, key });
}
