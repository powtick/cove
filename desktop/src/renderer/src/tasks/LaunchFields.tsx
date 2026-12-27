import { Check, GitFork, MessageSquare, MessagesSquare, SquarePen } from "lucide-react";
import { useMemo, useRef } from "react";
import { agentIdOf } from "../../../shared/agents";
import { maxAttachmentsFor, useAttachLimit } from "../detail/attach-limit";
import { AgentPill, ModelPicker } from "../detail/Choices";
import { ComposerBox } from "../detail/ComposerBox";
import { Chip, TargetChips } from "../detail/NewSessionTarget";
import { startAgent, useAgentsOn } from "../detail/new-session";
import { Pills } from "../detail/SessionPills";
import { useT } from "../i18n";
import { rememberModel } from "../settings/last-model";
import { canAttachFiles, connectionOf, deviceTarget, folderAt, hasModel, type NewAction, onlyDomain, projectOf, type Snapshot, type TaskAction, targetOf, writesCommands } from "../shared";
import { useStore } from "../store";
import { DropMenu, MenuItem, MenuSeparator } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import type { TaskLaunch } from "./launch";
import { sessionTo } from "./outcome";

/**
 * What it does: the new-session page's box, saved instead of sent. Over it, whether each run opens a session of its
 * own or all go on in the same one, then the device, the folder, and whether the session gets a worktree. `written`:
 * what it did when the dialog opened; one made on the command line can write to a session that was there before it.
 */
export function LaunchFields({
  domain,
  action,
  same,
  written,
  launch,
  draftKey,
  autoFocus,
  onChange,
  onSame,
}: {
  domain: string;
  action: TaskAction;
  same: boolean;
  written: TaskAction | undefined;
  launch: TaskLaunch;
  draftKey: string;
  autoFocus: boolean;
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
  return (
    <div ref={box} className={`flex flex-col gap-1 ${command ? "command-box" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-tight">
        <SessionChoice
          snap={snap}
          action={action}
          same={same && !command}
          only={command}
          written={written?.kind === "send" ? written : undefined}
          onSame={onSame}
          onWritten={(to) => onChange({ ...to, prompt: text, attachments })}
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

type SendAction = Extract<TaskAction, { kind: "send" }>;

/** A new session each time, or the same one: the first run opens it. A command's terminal ends with it, so it has `only` the first. */
function SessionChoice({
  snap,
  action,
  same,
  only,
  written,
  onSame,
  onWritten,
}: {
  snap: Snapshot;
  action: TaskAction;
  same: boolean;
  only: boolean;
  written: SendAction | undefined;
  onSame: (same: boolean) => void;
  onWritten: (action: SendAction) => void;
}) {
  const t = useT();
  const sends = action.kind === "send";
  const sentTo = (to: SendAction) => {
    const target = sessionTo(snap, to);
    return target ? t("tasks.sendTo", { session: target.title || t("detail.untitled") }) : t("tasks.sessionGone");
  };
  return (
    <DropMenu
      label={t("tasks.session")}
      className="min-w-0 rounded-item"
      trigger={
        <Chip icon={sends ? MessagesSquare : same ? MessageSquare : SquarePen} text={sends ? sentTo(action) : t(same ? "tasks.same" : "tasks.everyNew")} missing={sends && !sessionTo(snap, action)} />
      }
      menu={
        <>
          <MenuItem icon={SquarePen} checked={!sends && !same} onClick={() => onSame(false)}>
            {t("tasks.everyNew")}
          </MenuItem>
          {!only && (
            <MenuItem icon={MessageSquare} checked={!sends && same} onClick={() => onSame(true)}>
              {t("tasks.same")}
            </MenuItem>
          )}
          {written && (
            <>
              <MenuSeparator />
              <MenuItem icon={MessagesSquare} checked={sends} onClick={() => onWritten(written)}>
                {sentTo(written)}
              </MenuItem>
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
