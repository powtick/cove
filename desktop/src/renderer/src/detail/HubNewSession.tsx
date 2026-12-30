import { type CoveWorkspace, type Worktree, worktreeNameFor } from "@cove/backend/ops";
import { useMemo, useState } from "react";
import { useStore as useZustand } from "zustand";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { recordWriteFailure } from "../data/actions";
import { uploadAttachmentsOnHub } from "../data/attachments-web";
import { type LaunchPicks, pick, picksAt } from "../data/config-pills";
import { branchesOp, type CreatePlace, type CreateSessionInput, firstInputOf, hubFolders, placeFor, workspaceFor } from "../data/create-ops";
import { createSessionOnHub } from "../data/create-web";
import type { HubDataRuntime } from "../data/hub";
import { NO_LAUNCH } from "../data/launch";
import { useOpsState } from "../data/ops-state";
import { type Outgoing, outgoingTurn, rememberFirst } from "../data/outbox";
import { repoInputs } from "../data/topic-ops";
import { branchName, unscoped } from "../data/view";
import { type Agent, hasChat, hasModel, type Project, type Topic } from "../shared";
import type { NewFrom } from "../state";
import { useHandover } from "../topics/handover";
import type { StartingTopic } from "../topics/NewTopic";
import { ModelPicker } from "./Choices";
import { type Picked, putBack } from "./drafts";
import { NewSessionBody, useNewSession } from "./NewSessionBody";
import { madeWith } from "./new-session";
import { OpsBanner } from "./OpsBanner";
import { Pills } from "./SessionPills";
import { useLaunch } from "./use-launch";

/*
 * The new-session page on a hub (components §11): the same page as the samples', over the hub's devices and projects
 * (the snapshot lists them), the agents' launch settings (`hosts/list`), a project's branches (`repo/branches`) and
 * its folders (`fs/browse`, `repo/add`); sending is one `_cove/session/create`, a new worktree made with the session.
 */

const NO_WORKSPACES: Readonly<Record<string, CoveWorkspace>> = {};

interface Props {
  runtime: HubDataRuntime;
  from: NewFrom | null;
  domain: string | null;
  replacing: Topic | undefined;
  starting: StartingTopic | undefined;
}

export function HubNewSession({ runtime, from, domain, replacing, starting }: Props) {
  const page = useNewSession(from, domain, useHandover(replacing), starting, replacing);
  const { target, agent, draftKey } = page;
  const at = unscoped(target.machine);
  const hubId = at?.hub ?? domain ?? "";
  const device = at?.id ?? "";
  const workspaces = Object.values(useZustand(runtime.store, (s) => s.domains[hubId]?.data.workspaces) ?? NO_WORKSPACES);
  const devicePlatform = useZustand(runtime.store, (s) => s.domains[hubId]?.data.devices[device]?.platform);
  const place = page.home ? null : placeFor(workspaces, device, target, devicePlatform);
  const launch = usePageLaunch(runtime, target.machine, agent);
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
    if (!at || (!page.home && !place) || busy || waiting) return;
    const sent = { target, agent };
    const restore = () => {
      starting?.end(false);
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
        topic: starting
          ? { name: starting.begin(text), ...(starting.repos && { repos: repoInputs(starting.repos) }) }
          : replacing && { id: unscoped(replacing.id)?.id ?? "", replaces: unscoped(replacing.main)?.id ?? "" },
        onMade: () => {
          madeWith(sent.agent);
          starting?.end(true);
        },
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
      busy={busy || opening || (!page.home && place === null) || waiting}
      boxKey={boxKey}
      chatOnly={replacing !== undefined || starting !== undefined}
      onSend={send}
    />
  );
}

/** The page's launch settings: permission picks belong to one device and agent, the model picked is this agent's from then on. */
function usePageLaunch(runtime: HubDataRuntime, machine: string, agent: Agent) {
  const key = `${machine}\n${agentIdOf(agent)}`;
  const [picked, setPicked] = useState<LaunchPicks>({ key, values: {} });
  const at = picksAt(picked, key);
  if (at !== picked) setPicked(at);
  const launch = useLaunch(runtime, machine, agent, at);
  return { ...launch, choose: launch.remember, select: (option: string, value: string) => setPicked((p) => pick(picksAt(p, key), option, value)) };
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
  place: CreatePlace | null;
  config: Readonly<Record<string, string>>;
  service: string | null;
  text: string;
  files: Picked[];
  topic: CreateSessionInput["topic"];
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
        ...(params.topic ? { topic: params.topic } : {}),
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
