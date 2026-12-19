import { type CoveWorkspace, type Worktree, worktreeNameFor } from "@cove/backend/ops";
import { useEffect, useMemo, useState } from "react";
import { useStore as useZustand } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import { uploadAttachmentsOnHub } from "../data/attachments-web";
import { configPills, type LaunchPicks, launchConfig, pick, picksAt } from "../data/config-pills";
import { branchesOp, type CreatePlace, firstInputOf, hubFolders, placeFor, workspaceFor } from "../data/create-ops";
import { createSessionOnHub } from "../data/create-web";
import { refreshDomainHosts, useHostsState } from "../data/hosts";
import type { HubDataRuntime } from "../data/hub";
import { NO_LAUNCH } from "../data/launch";
import { launchSelection } from "../data/model-menu";
import { useOpsState } from "../data/ops-state";
import { type Outgoing, outgoingTurn, rememberFirst } from "../data/outbox";
import { branchName, unscoped } from "../data/view";
import { useLastModel } from "../settings/last-model";
import { type Agent, hasChat, hasModel, type Project } from "../shared";
import type { NewFrom } from "../state";
import { ModelPicker } from "./Choices";
import { type Picked, putBack } from "./drafts";
import { NewSessionBody, useNewSession } from "./NewSessionBody";
import { madeWith } from "./new-session";
import { OpsBanner } from "./OpsBanner";
import { Pills } from "./SessionPills";
import { useModelMenu } from "./use-model-menu";

/*
 * The new-session page on a hub (components §11): the same page as the samples', over the hub's devices and projects
 * (the snapshot lists them), the agents' launch settings (`hosts/list`), a project's branches (`repo/branches`) and
 * its folders (`fs/browse`, `repo/add`); sending is one `_cove/session/create`, a new worktree made with the session.
 */

const NO_WORKSPACES: Readonly<Record<string, CoveWorkspace>> = {};

export function HubNewSession({ runtime, from, domain }: { runtime: HubDataRuntime; from: NewFrom | null; domain: string | null }) {
  const page = useNewSession(from, domain);
  const { target, agent, draftKey } = page;
  const at = unscoped(target.machine);
  const hubId = at?.hub ?? domain ?? "";
  const device = at?.id ?? "";
  const workspaces = Object.values(useZustand(runtime.store, (s) => s.domains[hubId]?.data.workspaces) ?? NO_WORKSPACES);
  const devicePlatform = useZustand(runtime.store, (s) => s.domains[hubId]?.data.devices[device]?.platform);
  const place = placeFor(workspaces, device, target, devicePlatform);
  const launch = useLaunch(runtime, hubId, target.machine, agent);
  const waiting = hasModel(agent) && !launch.online;
  const folders = useMemo(() => hubFolders(runtime, hubId, device), [runtime, hubId, device]);
  const branches = useBranches(runtime, hubId, device, workspaces);
  // A name for each new worktree from the hub's words (api.md, worktree names): a fresh seed each time the page opens.
  const [names] = useState(() => {
    const seed = crypto.randomUUID();
    return (n: number) => worktreeNameFor(`${seed}:${n}`);
  });
  const [busy, setBusy] = useState(false);
  const [requestId, setRequestId] = useState("");
  const progress = useZustand(runtime.link(hubId)?.launches.store ?? NO_LAUNCH, (s) => s.requests.get(requestId));
  const [first, setFirst] = useState<Outgoing>();
  const opening = useOpsState((s) => s.pendingOpen !== null);
  const [boxKey, setBoxKey] = useState(0);

  const send = (text: string, files: Picked[]) => {
    if (!at || !place || busy || waiting) return;
    const sent = { target, agent };
    const restore = () => {
      putBack(draftKey, text.trim(), files);
      setBoxKey((n) => n + 1);
    };
    const initial: Outgoing | undefined =
      hasChat(agent) && (text.trim() || files.length)
        ? {
            id: crypto.randomUUID(),
            text: text.trim(),
            files,
            at: new Date().toISOString(),
            whenBusy: "queue",
          }
        : undefined;
    const requestId = crypto.randomUUID();
    setRequestId(requestId);
    setFirst(initial);
    setBusy(true);
    runDetached(
      "session.create",
      makeSession({
        requestId,
        hubId: at.hub,
        device: at.id,
        agent,
        place,
        service: launch.choice.service,
        config: launch.values,
        text,
        files,
        onMade: () => madeWith(sent.agent),
        initial,
        // The worktree was made and is kept (something was done in it): the target is that worktree now.
        onKept: (worktree) => {
          const { fresh: _made, ...place } = sent.target;
          page.setTarget({ ...place, branch: branchName(worktree, devicePlatform) });
          useOpsState.getState().setError("new", "worktree_created_session_failed");
          restore();
        },
        onFailed: restore,
      }).finally(() => setBusy(false)),
    );
  };

  return (
    <NewSessionBody
      page={page}
      onAgent={page.setAgent}
      folders={folders}
      names={names}
      branches={branches}
      banner={<OpsBanner opKey="new" />}
      left={hasModel(agent) && <Pills config={launch.pills.left} onSelect={launch.select} />}
      imagesAsFiles={!launch.image}
      model={
        hasModel(agent) && launch.choice.model !== "" && <ModelPicker groups={launch.groups} label={launch.label} choice={launch.choice} onChoose={launch.choose} disabled={!launch.online || busy} />
      }
      progress={progress}
      submitted={first && (busy || opening) ? outgoingTurn(first) : undefined}
      busy={busy || opening || place === null || waiting}
      boxKey={boxKey}
      onSend={send}
    />
  );
}

/** Bind device-specific permissions and the agent preference to the current device's menu. */
function useLaunch(runtime: HubDataRuntime, hubId: string, machine: string, agent: Agent) {
  const listed = useHostsState((s) => hubId in s.byHub);
  useEffect(() => {
    if (hubId && !listed) runDetached("hosts.list", refreshDomainHosts(runtime, hubId));
  }, [runtime, hubId, listed]);
  const id = agentIdOf(agent);
  const menu = useModelMenu(runtime, machine, hasModel(agent) ? id : undefined);
  const { config: launch } = menu;
  const key = `${machine}\n${id}`;
  const [picked, setPicked] = useState<LaunchPicks>({ key, values: {} });
  const at = picksAt(picked, key);
  if (at !== picked) setPicked(at);
  const { config, values } = launchConfig(launch, at.values);
  const pills = configPills(config, launch);
  const groups = menu.groupsFor(pills.model);
  const selection = launchSelection(useLastModel(id), values, groups, !!menu.retry);
  return {
    ...menu,
    groups,
    ...selection,
    pills,
    choose: menu.remember,
    select: (option: string, value: string) => setPicked((p) => pick(picksAt(p, key), option, value)),
  };
}

/** A git project's branches for the new-worktree form: its checkouts' until `repo/branches` has listed them all. */
function useBranches(runtime: HubDataRuntime, hubId: string, device: string, workspaces: readonly CoveWorkspace[]) {
  const [listed, setListed] = useState<Readonly<Record<string, { branches: string[]; remote: string[] }>>>({});
  const keyOf = (p: Project) => `${p.machine}\n${p.id ?? p.name}`;
  return {
    of: (p: Project): Project => {
      const got = listed[keyOf(p)];
      return got && p.git ? { ...p, git: { ...p.git, ...got } } : p;
    },
    load: (p: Project) => {
      const ws = workspaceFor(workspaces, device, { repo: p.name, project: p.id });
      if (ws?.kind !== "git") return;
      runDetached(
        "repo.branches",
        branchesOp(runtime, hubId, ws.id).then((got) => setListed((s) => ({ ...s, [keyOf(p)]: got }))),
      );
    },
  };
}

/**
 * Makes the session: the files uploaded first, then one `_cove/session/create` with the first message. A failure puts
 * what was written back into the box (the page says why, OpsBanner); a new worktree the hub kept becomes the target.
 */
async function makeSession(params: {
  hubId: string;
  device: string;
  agent: Agent;
  place: CreatePlace;
  config: Readonly<Record<string, string>>;
  service: string | null;
  text: string;
  files: Picked[];
  onMade: () => void;
  initial: Outgoing | undefined;
  requestId: string;
  onKept: (worktree: Worktree) => void;
  onFailed: () => void;
}): Promise<void> {
  const chat = hasChat(params.agent);
  const trimmed = params.text.trim();
  const written = trimmed !== "" || params.files.length > 0;
  try {
    const uploaded = chat && params.files.length > 0 ? await uploadAttachmentsOnHub(params.hubId, params.files) : [];
    const first = firstInputOf(trimmed, uploaded, params.initial?.id);
    const outcome = await createSessionOnHub(
      {
        hubId: params.hubId,
        requestId: params.requestId,
        device: params.device,
        agent: agentIdOf(params.agent),
        ...(chat ? { service: params.service, config: params.config } : { form: "terminal" as const }),
        place: params.place,
        ...first,
      },
      (created) => {
        if (params.initial && first) rememberFirst(created.scopedId, { ...params.initial, parts: first.firstParts }, created.result.first_input, Date.now);
      },
    );
    if (outcome.ok) return params.onMade();
    if (outcome.kind === "worktree_created") return params.onKept(outcome.worktree);
    if (written) params.onFailed();
  } catch (error) {
    recordWriteFailure("new", { hubId: params.hubId, op: "files/uploads", error });
    if (written) params.onFailed();
  }
}
