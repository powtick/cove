import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Transcript, Turn } from "../conversation";
import type { FolderSource } from "../data/create-ops";
import { useT } from "../i18n";
import { lastLooked, settled } from "../new-from";
import { hasAppUpdate, useAppUpdate } from "../settings/update";
import {
  type Agent,
  canAttachFiles,
  canSendEmpty,
  connectionOf,
  deviceTarget,
  type Fresh,
  freshFor,
  freshName,
  freshTarget,
  groupRowKey,
  hasChat,
  onlyDomain,
  type Project,
  placeOf,
  projectOf,
  type Snapshot,
  type Target,
  type Topic,
  topicReposOn,
} from "../shared";
import type { NewFrom } from "../state";
import { useStore } from "../store";
import type { StartingTopic } from "../topics/NewTopic";
import { Button } from "../ui/Form";
import { Presence } from "../ui/Presence";
import { syncSpinElement } from "../ui/spinSync";
import { maxAttachmentsFor, useAttachLimit } from "./attach-limit";
import { AgentPill } from "./Choices";
import { ComposerBox } from "./ComposerBox";
import { problemAction, problemText, useProblem } from "./connection";
import { newDraftKey, type Picked } from "./drafts";
import { FolderBrowser } from "./FolderBrowser";
import { NewSessionHero } from "./NewSessionHero";
import { TargetChips } from "./NewSessionTarget";
import { NewWorktreeDialog } from "./NewWorktree";
import { keep, startAgent, startOf, useAgentsOn } from "./new-session";
import { WorkingLine } from "./WorkingLine";
import { FirstMessage } from "./YourMessage";

/*
 * The new-session page whatever its data (components §11): the samples (NewSessionPage.tsx) and a hub
 * (HubNewSession.tsx) follow the same rules (design/fixtures/targets.js) and draw the same page; only where the
 * data comes from and what sending does differ.
 */

/**
 * The page's domain, where the session goes and with which agent: from where it was opened, or as it was left. Until
 * something is picked on the page, the start is taken again while it is not settled (new-from.ts: a hub's devices,
 * projects and sessions arrive one after another, and what was left may be gone); an agent picked stays either way.
 * `draft`: writes in a draft of its own, not the domain's. `starting`: a topic, on any of several domains' devices.
 */
export function useNewSession(from: NewFrom | null, domain: string | null, draft?: string, starting?: StartingTopic, replacing?: Topic) {
  const all = useStore((s) => s.snap);
  const snap = useMemo(() => (domain ? onlyDomain(all, domain) : all), [all, domain]);
  const home = !!(starting || replacing) && topicReposOn(snap, domain);
  const draftKey = draft ?? starting?.draft ?? (domain ? newDraftKey(domain) : "new");
  const [last] = useState(() => starting?.last ?? lastLooked(useStore.getState().cursor));
  const [start] = useState(() => startOf(snap, from, last, draftKey));
  const [target, setTarget] = useState<Target>(start.target);
  const [agent, setAgent] = useState<Agent>(start.agent);
  const [picked, setPicked] = useState({ target: false, agent: false });
  // A newly imported project may still be on its way. React only to an actual removal.
  const registered = target.repo && projectOf(snap, target) ? groupRowKey(target) : null;
  const [previous, setPrevious] = useState(registered);
  if (previous !== registered) setPrevious(registered);
  if (!registered && previous === groupRowKey(target)) {
    setTarget(deviceTarget(snap, target.machine));
    setPicked({ ...picked, target: true });
  } else if (!picked.target && !settled(snap, from, last, target)) {
    const again = startOf(snap, from, last, draftKey);
    if (!sameTarget(again.target, target)) {
      setTarget(again.target);
      if (!picked.agent) setAgent(again.agent);
    }
  }
  useEffect(() => keep(draftKey, target, agent), [draftKey, target, agent]);
  return {
    snap,
    domain,
    draftKey,
    starting,
    home,
    homeName: replacing?.name ?? starting?.name,
    source: home ? replacing?.home : undefined,
    target,
    setTarget: (next: Target) => {
      setPicked((p) => ({ ...p, target: true }));
      setTarget(next);
    },
    agent,
    setAgent: (next: Agent) => {
      setPicked((p) => ({ ...p, agent: true }));
      setAgent(next);
    },
  };
}

type NewSession = ReturnType<typeof useNewSession>;

/** The same place: a start taken again never has a new worktree, and one left with it is the very target kept. */
const sameTarget = (a: Target, b: Target) => a.machine === b.machine && a.project === b.project && a.repo === b.repo && a.branch === b.branch && a.fresh === b.fresh;

/**
 * The page itself, whatever the data: the middle, the target chips and their windows (New Worktree, Import Project), the box,
 * and the one line under it when the session cannot start (no project here, the agent not installed). The device out of
 * reach folds the box into the line that says so (states.md §2) and locks everything but the device.
 */
export function NewSessionBody({
  page,
  onAgent,
  folders,
  names,
  branches,
  banner,
  left,
  model,
  imagesAsFiles = false,
  busy = false,
  submitted,
  progress,
  boxKey,
  chatOnly = false,
  onSend,
}: {
  page: NewSession;
  /** Another agent (picked, or the device's first): with its own default model and effort. */
  onAgent: (agent: Agent) => void;
  /** “Import Project…” on the target's device. */
  folders: FolderSource<Target>;
  /** The new-worktree form's n-th name (the sample's list by default). */
  names?: ((n: number) => string) | undefined;
  /** A git project with all its branches, and asking for them (a hub lists them when the form opens). */
  branches?: { of: (project: Project) => Project; load: (project: Project) => void } | undefined;
  /** Over the target row: what went wrong making the last one. */
  banner?: ReactNode;
  /** After ＋ at the lower left: the permission mode. */
  left: ReactNode;
  /** Before send, after the agent: the model and its effort. */
  model: ReactNode;
  /** The model cannot see images: every image goes as a file (components §7“Attachments”). */
  imagesAsFiles?: boolean;
  /** Not to be sent now (one is being made, or the target is not known yet). */
  busy?: boolean;
  submitted?: Turn | undefined;
  progress?: Transcript["working"];
  /** Changing it mounts the box again (a draft put back into it). */
  boxKey?: number;
  /** A terminal cannot be what is made (a topic's main session). */
  chatOnly?: boolean;
  onSend: (text: string, files: Picked[]) => void;
}) {
  const t = useT();
  const { snap, domain, draftKey, starting, target, setTarget, agent } = page;
  const installed = useAgentsOn(target.machine);
  const agents = chatOnly ? installed.filter(hasChat) : installed;
  const machine = snap.machines.find((m) => m.id === target.machine);
  const limit = useAttachLimit(machine?.domain);
  // A domain with no device yet says what its hub says, not an offline device without a name.
  const problem = useProblem(target.machine, domain);
  const canUpdate = hasAppUpdate(useAppUpdate());
  const stripAction = problem ? problemAction(t, problem, canUpdate) : null;
  const reachable = connectionOf(snap, target.machine) === "online";
  const box = useRef<HTMLDivElement>(null);
  const prompt = () => box.current?.querySelector("textarea") ?? null;
  const [importing, setImporting] = useState(false);
  const withBranches = (p: Project) => (branches ? branches.of(p) : p);
  const worktree = useWorktreeForm(snap, target, withBranches, names);
  const machineName = machine?.name ?? "";
  const reason = useStartReason(page, agents, machineName);

  return (
    <div className={`flex min-h-0 flex-1 flex-col items-center ${submitted ? "pb-3" : "px-3 pb-bar"}`}>
      {submitted ? (
        <div className="@container min-h-0 w-full flex-1 overflow-y-auto">
          <div className="conversation-column flex flex-col gap-2 pt-3 pb-6" ref={scrollToPrompt}>
            <FirstMessage turn={submitted} />
            {progress && <WorkingLine work={progress} />}
          </div>
        </div>
      ) : (
        <Hero page={page} machine={machineName} />
      )}
      <div ref={box} inert={!!submitted} className={`flex w-full max-w-content flex-col gap-1 ${submitted ? "px-4" : ""}`}>
        {banner}
        {!submitted && progress && <WorkingLine work={progress} />}
        {!submitted && (
          <TargetChips
            deviceOnly={page.home}
            snap={starting?.snap ?? snap}
            target={target}
            locked={problem !== null || !reachable}
            prompt={prompt}
            onDevice={(id) => {
              if (id === target.machine) return;
              if (!snap.machines.some((m) => m.id === id)) return starting?.onElsewhere(id);
              setTarget(deviceTarget(snap, id));
              onAgent(startAgent(id));
            }}
            onTarget={setTarget}
            onFresh={(p) => {
              branches?.load(p);
              worktree.open(p);
            }}
            onImport={() => setImporting(true)}
          />
        )}
        <ComposerBox
          key={boxKey}
          draftKey={draftKey}
          label={t("detail.prompt")}
          tall={!submitted}
          autoFocus
          // design-lint: allow H13 (the new-session box's one placeholder, states.md §4)
          placeholder={t("newSession.describe")}
          disabled={problem !== null}
          note={problem ? (problem.kind === "offline" ? t("newSession.reconnecting", { machine: problem.name }) : problemText(t, problem)) : undefined}
          noteLead={problem?.kind === "offline" ? <span ref={syncSpinElement} className="spin" aria-hidden="true" /> : undefined}
          retry={stripAction ? <Button onClick={stripAction.run}>{stripAction.label}</Button> : undefined}
          canSendEmpty={canSendEmpty(agent)}
          blocked={reason !== null || !reachable || busy}
          attach={{ limit, maxFiles: maxAttachmentsFor(machine?.domain), faded: !canAttachFiles(agent), asFiles: imagesAsFiles }}
          left={left}
          right={
            <>
              <AgentPill agent={agent} agents={agents} onPick={onAgent} />
              {model}
            </>
          }
          onText={starting?.onText}
          onSend={onSend}
        />
        <Presence className="error-in [--error-gap:var(--spacing)]">
          {reason && !problem && (
            <p role="status" data-reason-line="" className="m-0 px-2 text-base text-text2">
              {reason}
            </p>
          )}
        </Presence>
      </div>
      {/* As much room under the box as the middle has over it: the box stays in the middle of the page. */}
      {!submitted && <div className="flex-1" />}
      <NewWorktreeDialog
        snap={snap}
        project={worktree.project}
        start={worktree.start}
        reroll={worktree.reroll}
        finalFocus={prompt}
        onDone={(fresh: Fresh) => {
          if (worktree.project) setTarget(freshTarget(snap, worktree.project, fresh));
          worktree.close();
        }}
        onClose={worktree.close}
      />
      <FolderBrowser
        open={importing}
        source={folders}
        finalFocus={prompt}
        onSelect={(made: Target) => {
          setTarget(made);
          setImporting(false);
          prompt()?.focus();
        }}
        onClose={() => setImporting(false)}
      />
    </div>
  );
}

/**
 * The new-worktree window's state: the project it is open for (with all its branches, as far as they are known), what
 * it opened with, and the name counter the page keeps (a walkthrough repeats its names). However it closes, the prompt
 * takes the focus (the menu that opened it is gone).
 */
function useWorktreeForm(snap: Snapshot, target: Target, withBranches: (p: Project) => Project, names: ((n: number) => string) | undefined) {
  const [opened, setOpened] = useState<Project | null>(null);
  const [start, setStart] = useState<Fresh | null>(null);
  const counter = useRef(0);
  const project = opened && withBranches(opened);
  return {
    project,
    start,
    open: (p: Project) => {
      const made = freshFor(snap, withBranches(p), target, counter.current, names);
      counter.current = made.next;
      setStart(made.fresh);
      setOpened(p);
    },
    reroll: () => {
      const made = project ? freshName(snap, project, counter.current, names) : null;
      if (!made) return "";
      counter.current = made.next;
      return made.name;
    },
    close: () => setOpened(null),
  };
}

/** Why a session cannot start there: no project, or its agent is not installed. */
function useStartReason({ home, target, agent, source, snap }: NewSession, agents: readonly Agent[], machineName: string) {
  const t = useT();
  if (source && source.device !== target.machine && connectionOf(snap, source.device) !== "online") return t("topics.homeAway");
  if (!home && !target.repo) return t("newSession.noProject", { machine: machineName });
  if (!agents.includes(agent)) return t("newSession.notInstalled", { machine: machineName, agent: t(`agent.${agent}`) });
  return null;
}

function scrollToPrompt(column: HTMLDivElement | null) {
  const view = column?.parentElement;
  if (!view || !column) return;
  const observer = new ResizeObserver(() => {
    view.scrollTop = view.scrollHeight;
  });
  observer.observe(column);
  return () => observer.disconnect();
}

function Hero({ page, machine }: { page: NewSession; machine: string }) {
  const t = useT();
  if (page.home) return <NewSessionHero agent={page.agent} project={page.homeName || t("topics.new")} where={machine} />;
  const { name, path } = placeOf(page.snap, page.target);
  return <NewSessionHero agent={page.agent} project={name} where={t("newSession.where", { machine, path })} />;
}
