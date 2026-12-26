import { Check, GitFork, MessagesSquare, SquarePen } from "lucide-react";
import { useMemo, useRef } from "react";
import { agentIdOf } from "../../../shared/agents";
import { maxAttachmentsFor, useAttachLimit } from "../detail/attach-limit";
import { AgentPill, ModelPicker } from "../detail/Choices";
import { ComposerBox } from "../detail/ComposerBox";
import { Chip, TargetChips } from "../detail/NewSessionTarget";
import { startAgent, useAgentsOn } from "../detail/new-session";
import { Pills } from "../detail/SessionPills";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { rememberModel } from "../settings/last-model";
import {
  attentionOf,
  canAttachFiles,
  connectionOf,
  deviceTarget,
  folderAt,
  hasChat,
  hasModel,
  type NewAction,
  onlyDomain,
  projectOf,
  type Snapshot,
  type TaskAction,
  targetOf,
  writesCommands,
} from "../shared";
import { useStore } from "../store";
import { DropMenu, MenuItem, MenuSeparator, SubMenu } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import type { TaskLaunch } from "./launch";
import { sessionTo } from "./outcome";

/**
 * What it does: the new-session page's box, saved instead of sent. Over it, whether each run opens a session of its
 * own or writes to one that is there, then the device, the folder, and whether each run gets a worktree. `fresh`: what
 * a new session would start with, kept while an existing one is chosen.
 */
export function LaunchFields({
  domain,
  action,
  fresh,
  launch,
  draftKey,
  autoFocus,
  onChange,
}: {
  domain: string;
  action: TaskAction;
  fresh: NewAction;
  launch: TaskLaunch;
  draftKey: string;
  autoFocus: boolean;
  onChange: (action: TaskAction) => void;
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
  return (
    <div ref={box} className={`flex flex-col gap-1 ${command ? "command-box" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-tight">
        <SessionChoice
          snap={snap}
          action={action}
          onNew={() => onChange({ ...fresh, prompt: text, attachments })}
          onSession={(session) => onChange({ kind: "send", session, prompt: text, attachments })}
        />
        {mine && <Where snap={snap} action={mine} prompt={prompt} onChange={onChange} />}
      </div>
      <ComposerBox
        draftKey={draftKey}
        label={t("detail.prompt")}
        tall
        plain
        autoFocus={autoFocus}
        // design-lint: allow H13 (the new-session box in the automation dialog, states.md §4)
        placeholder={t(command ? "detail.runCommand" : "newSession.describe")}
        attach={{ limit, maxFiles: maxAttachmentsFor(domain), faded: mine !== null && !canAttachFiles(mine.agent), asFiles: mine !== null && !launch.image }}
        left={mine && <Pills config={launch.left} onSelect={(option, value) => onChange({ ...mine, config: { ...mine.config, [option]: value } })} />}
        right={mine && <Agent action={mine} launch={launch} onChange={onChange} />}
        onText={(next) => onChange({ ...action, prompt: next })}
      />
    </div>
  );
}

/** A new session each time, or one of the domain's that is there. */
function SessionChoice({ snap, action, onNew, onSession }: { snap: Snapshot; action: TaskAction; onNew: () => void; onSession: (id: string) => void }) {
  const t = useT();
  const target = sessionTo(snap, action);
  const name = (title: string) => title || t("detail.untitled");
  const said = action.kind === "new" ? t("tasks.everyNew") : target ? t("tasks.sendTo", { session: name(target.title) }) : t("tasks.sessionGone");
  const sessions = snap.sessions.filter((s) => hasChat(s.agent));
  return (
    <DropMenu
      label={t("tasks.what")}
      className="min-w-0 rounded-item"
      trigger={<Chip icon={action.kind === "new" ? SquarePen : MessagesSquare} text={said} missing={action.kind === "send" && !target} />}
      menu={
        <>
          <MenuItem icon={SquarePen} checked={action.kind === "new"} onClick={onNew}>
            {t("tasks.everyNew")}
          </MenuItem>
          {sessions.length > 0 && (
            <>
              <MenuSeparator />
              <SubMenu
                icon={MessagesSquare}
                label={t("tasks.toExisting")}
                checked={action.kind === "send"}
                menu={sessions.map((s) => (
                  <MenuItem key={s.id} icon={<AgentMark agent={s.agent} attention={attentionOf(s)} />} checked={s.id === target?.id} onClick={() => onSession(s.id)}>
                    {name(s.title)}
                  </MenuItem>
                ))}
              />
            </>
          )}
        </>
      }
    />
  );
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

function Agent({ action, launch, onChange }: { action: NewAction; launch: TaskLaunch; onChange: (action: NewAction) => void }) {
  const agents = useAgentsOn(action.machine);
  const { service: _service, ...rest } = action;
  return (
    <>
      <AgentPill agent={action.agent} agents={agents} onPick={(agent) => agent !== action.agent && onChange({ ...rest, agent, config: {} })} />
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
