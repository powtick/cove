// The new main session in a topic's form (topics §4): where it goes, with which agent, model and permissions, as on
// the new-session page; the topic and its session are made in one request. Samples and a hub draw the same form.

import { createElement, type ReactNode, useMemo, useState } from "react";
import { useStore as useZustand } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import { placeFor } from "../data/create-ops";
import { createSessionOnHub } from "../data/create-web";
import type { HubDataRuntime } from "../data/hub";
import { NO_LAUNCH } from "../data/launch";
import { live } from "../data/live";
import { unscoped } from "../data/view";
import { carryChoices, ModelPicker, ModelPill, ModePill, useModel } from "../detail/Choices";
import { usePageLaunch } from "../detail/HubNewSession";
import { useStartReason } from "../detail/NewSessionBody";
import { defaultAgent, madeWith, startAgent, useAgentsOn } from "../detail/new-session";
import { Pills } from "../detail/SessionPills";
import { startFrom } from "../new-from";
import { currentPane } from "../panes";
import { type Agent, connectionOf, deviceTarget, hasChat, hasModel, modelFields, type Snapshot, type Target } from "../shared";
import { useStore } from "../store";
import type { Transcript } from "../transcript";
import { besidesDetail, makeSampleTopic } from "./sample";

export interface Fresh {
  readonly target: Target;
  readonly setTarget: (target: Target) => void;
  readonly setDevice: (machine: string) => void;
  readonly agent: Agent;
  readonly agents: readonly Agent[];
  readonly setAgent: (agent: Agent) => void;
  /** The agent's model and permission menus. */
  readonly choices: ReactNode;
  /** Why it cannot start there. */
  readonly reason: string | null;
  readonly ready: boolean;
  readonly progress?: Transcript["working"];
  /** Makes the topic by this name with the session and opens it; false when the hub refused. */
  readonly make: (name: string) => Promise<boolean>;
}

/** Starts at the place of the session on screen, else the last one looked at, as the new-session page does. */
function usePlace(snap: Snapshot) {
  const [target, setTarget] = useState(() => {
    const s = useStore.getState();
    const shown = currentPane(s)?.id ?? null;
    const last = shown ?? (s.cursor?.startsWith("s:") ? s.cursor.slice(2) : null);
    return startFrom(snap, null, last).target;
  });
  const agents = useAgentsOn(target.machine).filter(hasChat);
  const [picked, setAgent] = useState<Agent>(() => startAgent(target.machine, defaultAgent()));
  const agent = agents.find((a) => a === picked) ?? agents[0] ?? picked;
  const machineName = snap.machines.find((m) => m.id === target.machine)?.name ?? "";
  const reason = useStartReason(target, agent, agents, machineName);
  const online = connectionOf(snap, target.machine) === "online";
  return {
    target,
    setTarget,
    setDevice: (machine: string) => {
      if (machine === target.machine) return;
      setTarget(deviceTarget(snap, machine));
      setAgent(startAgent(machine));
    },
    agent,
    agents,
    setAgent,
    reason,
    ready: online && reason === null,
  };
}

function hubFresh(runtime: HubDataRuntime) {
  return (snap: Snapshot, opKey: string): Fresh => {
    const place = usePlace(snap);
    const { target, agent } = place;
    const { machine } = target;
    const at = useMemo(() => unscoped(machine), [machine]);
    const hubId = at?.hub ?? "";
    const workspaces = useZustand(runtime.store, (s) => s.domains[hubId]?.data.workspaces);
    const platform = useZustand(runtime.store, (s) => s.domains[hubId]?.data.devices[at?.id ?? ""]?.platform);
    const where = useMemo(() => (at ? placeFor(Object.values(workspaces ?? {}), at.id, target, platform) : null), [at, workspaces, target, platform]);
    const launch = usePageLaunch(runtime, target.machine, agent);
    const [requestId, setRequestId] = useState("");
    const progress = useZustand(runtime.link(hubId)?.launches.store ?? NO_LAUNCH, (s) => s.requests.get(requestId));
    return {
      ...place,
      ready: place.ready && where !== null && launch.online,
      progress,
      choices: [
        launch.choice.model !== "" &&
          createElement(ModelPicker, { key: "model", groups: launch.groups, label: launch.label, choice: launch.choice, onChoose: launch.choose, disabled: !launch.online }),
        createElement(Pills, { key: "pills", config: launch.pills.left, onSelect: launch.select }),
      ],
      make: async (name) => {
        if (!at || !where) return false;
        const requestId = crypto.randomUUID();
        setRequestId(requestId);
        const outcome = await createSessionOnHub(
          { hubId, requestId, device: at.id, agent: agentIdOf(agent), service: launch.choice.service, config: launch.values, place: where, topic: { name } },
          undefined,
          opKey,
        );
        if (outcome.ok) madeWith(agent);
        return outcome.ok;
      },
    };
  };
}

function useSampleFresh(snap: Snapshot): Fresh {
  const place = usePlace(snap);
  const { target, agent } = place;
  const menu = useModel("new", agent, snap.machines.find((m) => m.id === target.machine)?.domain, target.machine);
  return {
    ...place,
    choices: hasModel(agent) && [createElement(ModelPill, { key: "model", menu, choiceKey: "new", agent }), createElement(ModePill, { key: "mode", agent, choiceKey: "new" })],
    make: (name) => {
      const { create, openTopic } = useStore.getState();
      const id = besidesDetail(() => create({ ...target, agent }, name, modelFields(menu.choice)));
      madeWith(agent);
      carryChoices("new", id, agent, menu.choice);
      openTopic(makeSampleTopic(id, name));
      return Promise.resolve(true);
    },
  };
}

export const useFresh: (snap: Snapshot, opKey: string) => Fresh = live ? hubFresh(live) : useSampleFresh;
