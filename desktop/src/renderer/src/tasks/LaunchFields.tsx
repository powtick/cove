import { Check, GitFork } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { agentIdOf } from "../../../shared/agents";
import { live } from "../data/live";
import { scoped, unscoped } from "../data/view";
import { maxAttachmentsFor, useAttachLimit } from "../detail/attach-limit";
import { AgentPill, ModelPicker } from "../detail/Choices";
import { ComposerBox } from "../detail/ComposerBox";
import { TargetChips } from "../detail/NewSessionTarget";
import { startAgent, useAgentsOn } from "../detail/new-session";
import { Pills } from "../detail/SessionPills";
import { DestinationPicker } from "../events/DestinationPicker";
import { type Destination, useOffers } from "../events/destinations";
import { useT } from "../i18n";
import { useModuleDomains } from "../nav/modules";
import { rememberModel } from "../settings/last-model";
import { canAttachFiles, connectionOf, deviceTarget, folderAt, hasChat, hasModel, type NewAction, onlyDomain, projectOf, type Snapshot, type TaskAction, targetOf, writesCommands } from "../shared";
import { useStore } from "../store";

import { Icon } from "../ui/Icon";
import type { TaskLaunch } from "./launch";
import { sessionTo } from "./outcome";

/**
 * What it does: the new-session page's box, saved instead of sent. Over it, whether each run opens a session of its
 * own or goes on in an existing one. Topics follow the current lead at dispatch.
 */
export function LaunchFields({
  domain,
  action,
  same,
  attachment,
  launch,
  draftKey,
  onChange,
  onSame,
}: {
  domain: string;
  action: TaskAction;
  same: boolean;
  attachment: ReactNode;
  launch: TaskLaunch;
  draftKey: string;
  onChange: (action: TaskAction) => void;
  onSame: (same: boolean) => void;
}) {
  const t = useT();
  const all = useStore((s) => s.snap);
  const snap = useMemo(() => onlyDomain(all, domain), [all, domain]);
  const box = useRef<HTMLDivElement>(null);
  const prompt = () => box.current?.querySelector("textarea") ?? null;
  const limit = useAttachLimit(domain);
  const mine = action.kind === "new" ? action : null;
  const command = mine !== null && writesCommands(mine.agent);
  const { prompt: text, attachments } = action;
  const offers = useOffers(domain);
  const withTopics = useModuleDomains("topics");
  const topics = !withTopics || withTopics.includes(domain);
  const [stored, pick] = useState<Destination>(() => initial(snap, action, same));
  const destination = mine ? { ...stored, mode: same ? ("same" as const) : ("new_session" as const) } : stored;
  const choose = (next: Destination) => {
    pick(next);
    if (next.mode === "same" || next.mode === "new_session") return onSame(next.mode === "same");
    const scope = (id: string) => (live ? scoped(domain, id) : id);
    const topic = next.mode === "topic" ? next.topic : undefined;
    const id = next.mode === "session" ? next.session?.id : topic?.lead;
    onChange({ kind: "send", session: id ? scope(id) : "", ...(topic && { topic: scope(topic.id) }), prompt: text, attachments });
  };
  return (
    <div ref={box} className={`flex flex-col gap-1 ${command ? "command-box" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-tight">
        {!command && <DestinationPicker domain={domain} value={destination} offers={offers} topics={topics} onChange={choose} automation />}
        {mine && <Where snap={snap} action={mine} prompt={prompt} onChange={onChange} />}
      </div>
      <ComposerBox
        above={attachment}
        draftKey={draftKey}
        label={t("detail.prompt")}
        tall
        plain
        // design-lint: allow H13 (the new-session box in an automation's form, states.md §4)
        placeholder={t(command ? "detail.runCommand" : "newSession.describe")}
        attach={{ limit, maxFiles: maxAttachmentsFor(domain), faded: mine !== null && !canAttachFiles(mine.agent), asFiles: mine !== null && !launch.image }}
        left={mine && <Pills config={launch.left} onSelect={(option, value) => onChange({ ...mine, config: { ...mine.config, [option]: value } })} />}
        right={mine && <Agent messagesOnly={!!attachment} action={mine} launch={launch} onChange={onChange} />}
        onText={(next) => onChange({ ...action, prompt: next })}
      />
    </div>
  );
}

function initial(snap: Snapshot, action: TaskAction, same: boolean): Destination {
  if (action.kind === "new") return { mode: same ? "same" : "new_session" };
  const plain = (key: string) => unscoped(key)?.id ?? key;
  const s = sessionTo(snap, action);
  if (action.topic) {
    const topic = snap.topics?.find((t) => t.id === action.topic);
    return { mode: "topic", topic: { id: plain(action.topic), lead: plain(action.session), title: topic?.name ?? action.topic, detail: s?.repo ?? "" } };
  }
  return { mode: "session", session: { id: plain(action.session), title: s?.title || action.session, detail: "", ...(s && { agent: s.agent }) } };
}

/** The new-session page's device and project; a git project can give each run a worktree of its own. */
function Where({ snap, action, prompt, onChange }: { snap: Snapshot; action: NewAction; prompt: () => HTMLElement | null; onChange: (action: NewAction) => void }) {
  const t = useT();
  const target = targetOf(snap, action);
  const git = projectOf(snap, target)?.git !== undefined;
  const { worktree_id: _worktree, subdir: _subdir, ...rest } = action;
  return (
    <>
      <TargetChips
        snap={snap}
        target={target}
        locked={connectionOf(snap, action.machine) !== "online"}
        gone={action.project === "" ? undefined : t("tasks.folderGone")}
        prompt={prompt}
        onDevice={(machine) => {
          if (machine === action.machine) return;
          const agent = startAgent(machine, action.agent);
          const { service: _service, ...plain } = rest;
          const place = folderAt(snap, deviceTarget(snap, machine));
          // Another device has its own services, and another agent its own settings.
          onChange({ ...plain, ...place, own: action.own && place.worktree_id !== undefined, agent, config: agent === action.agent ? action.config : {} });
        }}
        onTarget={(next) => {
          const place = folderAt(snap, next);
          onChange({ ...rest, ...place, own: action.own && place.worktree_id !== undefined });
        }}
      />
      {git && (
        <button
          type="button"
          aria-pressed={action.own}
          onClick={() => onChange({ ...action, own: !action.own })}
          className={`flex h-hit shrink-0 items-center gap-tight rounded-item px-1 text-small outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${action.own ? "bg-fill2 text-text" : "text-text3 hover:bg-fill hover:text-text"}`}
        >
          <Icon icon={action.own ? Check : GitFork} className="size-icon-sm" />
          {t("tasks.own")}
        </button>
      )}
    </>
  );
}

function Agent({ messagesOnly, action, launch, onChange }: { messagesOnly: boolean; action: NewAction; launch: TaskLaunch; onChange: (action: NewAction) => void }) {
  const agents = useAgentsOn(action.machine);
  const { service: _service, ...rest } = action;
  return (
    <>
      <AgentPill agent={action.agent} agents={messagesOnly ? agents.filter(hasChat) : agents} onPick={(agent) => agent !== action.agent && onChange({ ...rest, agent, config: {} })} />
      {hasModel(action.agent) && launch.choice.model !== "" && (
        <ModelPicker
          groups={launch.groups}
          choice={launch.choice}
          label={launch.label}
          disabled={!launch.ready}
          retry={launch.retry}
          onChoose={(pick) => {
            const { service, model, effort } = pick;
            rememberModel(agentIdOf(action.agent), pick);
            const { model: _model, effort: _effort, ...config } = action.config;
            onChange({ ...rest, ...(service ? { service } : {}), config: { ...config, model, ...(effort ? { effort } : {}) } });
          }}
        />
      )}
    </>
  );
}
