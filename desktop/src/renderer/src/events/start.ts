import type { OpParams } from "@cove/backend/ops";
import { useEffect, useRef } from "react";
import { useStore as useZustand } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import { placeFor } from "../data/create-ops";
import { type HubDataRuntime, NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { unscoped } from "../data/view";
import { useNewSession } from "../detail/NewSessionBody";
import { useAgentsOn } from "../detail/new-session";
import { useLaunch } from "../detail/use-launch";
import { type Agent, connectionOf, hasChat, hasModel, topicReposOn } from "../shared";
import type { Destination } from "./destinations";

type DeliverTo = OpParams<"plugin/deliver">["target"];

/** What the last new session an event went to was started with, by domain. */
const lastStarts = new Map<string, Pick<Start, "agent" | "target">>();
export const rememberStart = (domain: string, { agent, target }: Start) => lastStarts.set(domain, { agent, target });

/** Where a new session for an event would start, and with which agent: as the new-session page picks them. */
export function useStart(domain: string, topic: boolean) {
  const page = useNewSession(null, domain, "delivery/" + domain);
  const initial = useRef(lastStarts.get(domain));
  const { target, setTarget, setAgent } = page;
  useEffect(() => {
    const saved = initial.current;
    if (saved && page.snap.machines.some((m) => m.id === saved.target.machine)) {
      initial.current = undefined;
      setTarget(saved.target);
      setAgent(saved.agent);
    }
  }, [setTarget, setAgent, page.snap.machines]);
  const agents: Agent[] = useAgentsOn(target.machine).filter(hasChat);
  const agent = agents.includes(page.agent) ? page.agent : (agents[0] ?? page.agent);
  const device = unscoped(target.machine)?.id ?? target.machine;
  const data = useZustand(live?.store ?? NO_HUB, (s) => s.domains[domain]?.data);
  const place = live ? placeFor(Object.values(data?.workspaces ?? {}), device, target, data?.devices[device]?.platform) : { workspace: target.project ?? target.repo };
  const home = topic && topicReposOn(page.snap, domain);
  const launch = useOptions(target.machine, agent);
  const locked = connectionOf(page.snap, target.machine) !== "online";
  return {
    ...page,
    home,
    agent,
    agents,
    locked,
    params: !locked && (home || place) && hasChat(agent) && launch ? { device, agent: agentIdOf(agent), place: home ? undefined : (place ?? undefined), ...launch } : undefined,
  };
}

function options(runtime: HubDataRuntime) {
  return (machine: string, agent: Agent) => {
    const launch = useLaunch(runtime, machine, agent, { values: {} });
    if (hasModel(agent) && !launch.online) return;
    return { config: launch.values, ...(launch.choice.service && { service: launch.choice.service }) };
  };
}
const useOptions = live ? options(live) : () => ({ config: {} });

export type Start = ReturnType<typeof useStart>;
/** Where events go, and with what a session for them starts. */
export type EventStart = Pick<Start, "agent" | "target"> & { readonly to: Destination };

/** What the hub is told of a destination; nothing while a session cannot start there. */
export function targetOf(value: Destination, start: Start): DeliverTo | undefined {
  const { mode, topic, session } = value;
  if (mode === "session") return session ? { kind: mode, session: session.id } : undefined;
  if (mode === "topic") return topic ? { kind: mode, topic: topic.id } : undefined;
  if (mode === "same" || !start.params) return;
  if (mode === "new_topic") return { kind: mode, ...start.params };
  return start.params.place ? { kind: mode, ...start.params, place: start.params.place } : undefined;
}
