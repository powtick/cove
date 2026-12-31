import { Check, Copy, GitFork, RotateCw, Trash2, Undo2 } from "lucide-react";
import { runDetached } from "../../../shared/detached";
import { feeds, outbox } from "../data/live";
import { sendFailure } from "../data/messages";
import { dismissInput, dropOutgoing, resendOutgoing, retryInput } from "../data/outbox";
import { useT } from "../i18n";
import { Automation } from "../marks/automation";
import { isThisDevice } from "../settings/store";
import { clockTime, type Session, STRINGS } from "../shared";
import { useStore } from "../store";
import { openTask, useTasks } from "../tasks/store";
import type { Turn } from "../transcript";
import { ContextMenu, MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { useCopied } from "../ui/useCopied";
import { AttachmentRows, Attachments } from "./Attachments";
import { problemOf } from "./connection";
import { EventAttachments } from "./EventAttachments";
import { useExtras } from "./extras";

/*
 * Your messages (components §6 user message): a bubble on the right in `chat`, nothing written above it.
 * Only a message sent from another device names it (“iPhone”); a scheduled task's names the task.
 * Hover reveals the time. Delivery problems are always visible below the message (states §1).
 */

export function YourMessage({
  session,
  index,
  turn,
  actions,
  rewindTo,
  canFork,
  turnIds,
}: {
  session: Session;
  index: number;
  turn: Turn;
  actions: boolean;
  rewindTo: number | undefined;
  canFork: boolean;
  turnIds: readonly string[] | undefined;
}) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const changed = turn.switched;
  const unsent = turn.unsent !== undefined;
  return (
    <div className="group/msg flex flex-col items-end gap-tight" data-unsent={unsent ? "" : undefined}>
      {changed && (
        <span data-model-switched="" className="text-caption text-text3">
          {t("detail.models.switched", { model: changed.model || t("detail.models.default"), time: clockTime(changed.at, zone) })}
        </span>
      )}
      <MessageHead turn={turn} />
      {turn.text && turn.attachments && <Attachments items={turn.attachments} />}
      <div className="message-line flex w-full items-end justify-end">
        <div className="relative min-w-0 flex-1 self-stretch">
          <div
            data-message-actions=""
            className="absolute right-0 bottom-0 flex h-act w-full flex-row-reverse flex-wrap-reverse content-start items-center overflow-clip pr-1 opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100"
          >
            {unsent ? (
              actions && <UnsentActions session={session} turn={turn} />
            ) : (
              <MessageActions session={session} index={index} turn={turn} rewindTo={actions ? rewindTo : undefined} canFork={actions && canFork} turnIds={turnIds} />
            )}
            <HoverTime turn={turn} />
          </div>
        </div>
        {turn.events?.length ? (
          <div className={`flex min-w-0 flex-col gap-1 ${BUBBLE}`}>
            <EventAttachments events={turn.events} />
            {turn.text}
          </div>
        ) : turn.text ? (
          unsent && actions ? (
            <UnsentBubble session={session} turn={turn} />
          ) : (
            <div className={BUBBLE}>{turn.text}</div>
          )
        ) : (
          turn.attachments && <Attachments items={turn.attachments} />
        )}
      </div>
      {turn.attachments && <AttachmentRows items={turn.attachments} />}
      <Presence className="error-in max-w-full items-end gap-tight [--error-gap:var(--spacing-tight)]">{unsent && <SendFailure session={session} turn={turn} actions={actions} />}</Presence>
    </div>
  );
}

const BUBBLE = "rounded-bubble bg-fill2 px-2 py-1 text-chat wrap-anywhere whitespace-pre-wrap text-text select-text";

/** A prompt whose session does not have an id yet. */
export function FirstMessage({ turn }: { turn: Turn }) {
  return (
    <div className="flex flex-col items-end gap-tight">
      {turn.attachments && <Attachments items={turn.attachments} />}
      {turn.text && <div className={`max-w-4/5 ${BUBBLE}`}>{turn.text}</div>}
      {turn.attachments && <AttachmentRows items={turn.attachments} />}
    </div>
  );
}

/** The one line above a bubble, only when there is something to say: the task that sent it, the other device. */
function MessageHead({ turn }: { turn: Turn }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const here = useStore((s) => STRINGS[s.lang].detail.thisDevice);
  const from = turn.from;
  const taskName = useTasks((s) => (from.kind === "task" ? s.tasks.find((x) => x.id === from.task)?.name : undefined));
  if (from.kind === "task") {
    return (
      <span className="flex items-center gap-tight px-1 text-caption text-text3">
        <Icon icon={Automation} className="size-icon-sm" />
        {taskName ? (
          <button type="button" onClick={() => openTask(from.task)} className="rounded-item text-text2 outline-none hover:text-text focus-visible:underline">
            {t("tasks.fromTask", { name: taskName })}
          </button>
        ) : null}
        <span>· {clockTime(from.at, zone)}</span>
      </span>
    );
  }
  // In the App the hub says which device sent it (by id); the sample writes this one as Mac.
  if (from.kind === "you" && from.device && !(from.deviceId ? isThisDevice(from.deviceId) : from.device === here)) {
    return (
      <span className="px-1 text-caption text-text3" data-device="">
        {from.device}
      </span>
    );
  }
  return null;
}

/** When it was sent, left of the bubble while the pointer is on the message (a task's line already says). */
function HoverTime({ turn }: { turn: Turn }) {
  const zone = useStore((s) => s.snap.time_zone);
  if (turn.from.kind === "task") return null;
  return <time className="flex h-act shrink-0 items-center pr-tight text-caption text-text3">{clockTime(turn.from.at, zone)}</time>;
}

/** Delete, and retry while it could go (`resend` null when the device or the hub is out of reach). In the App they act on the message held here. */
function useUnsent(session: Session, turn: Turn) {
  const dropUnsent = useExtras((s) => s.dropUnsent);
  const reachable = useStore((s) => problemOf(s.snap, session.machine) === null);
  const held = turn.unsent?.id;
  if (outbox && held !== undefined) {
    const deps = outbox;
    const rev = turn.unsent?.revision;
    const retry = () => (rev === undefined ? resendOutgoing(deps, session.id, held) : retryInput(deps.runtime, feeds, session.id, held, rev));
    return {
      resend: reachable && turn.unsent?.canRetry !== false && !turn.unsent?.retrying ? () => runDetached("session.resend", retry()) : null,
      remove: () => (rev === undefined ? dropOutgoing(session.id, held) : dismissInput(session.id, held, rev)),
    };
  }
  return { resend: reachable && turn.unsent?.canRetry !== false ? () => dropUnsent(session, turn.from.at, true) : null, remove: () => dropUnsent(session, turn.from.at) };
}

/** An unsent bubble: right-click to retry or delete. */
function UnsentBubble({ session, turn }: { session: Session; turn: Turn }) {
  const t = useT();
  const { resend, remove } = useUnsent(session, turn);
  return (
    <ContextMenu
      canOpen={() => true}
      className="flex max-w-4/5 justify-end"
      menu={
        <>
          {resend && (
            <MenuItem icon={RotateCw} onClick={resend}>
              {t("detail.resend")}
            </MenuItem>
          )}
          <MenuItem icon={Trash2} danger onClick={remove}>
            {t("detail.deleteUnsent")}
          </MenuItem>
        </>
      }
    >
      <div className={`max-w-full ${BUBBLE}`}>{turn.text}</div>
    </ContextMenu>
  );
}

function UnsentActions({ session, turn }: { session: Session; turn: Turn }) {
  const t = useT();
  const { remove } = useUnsent(session, turn);
  const [copied, copy] = useCopied("copy_message");
  return (
    <div className="flex shrink-0">
      {turn.text && <IconButton icon={copied ? Check : Copy} label={t("history.copy")} small onClick={() => copy(turn.text)} />}
      <IconButton icon={Trash2} label={t("detail.deleteUnsent")} small onClick={remove} />
    </div>
  );
}

/** The reason and retry stay visible without hovering, including on a message with only attachments. */
function SendFailure({ session, turn, actions }: { session: Session; turn: Turn; actions: boolean }) {
  const t = useT();
  const machine = useStore((s) => s.snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine);
  const { resend } = useUnsent(session, turn);
  const code = turn.unsent?.code ?? "";
  const detail = code && (turn.unsent?.detail ?? code);
  const reason = sendFailure(t, code, { machine, agent: t(`agent.${session.agent}`) });
  return (
    <div className="max-w-full" data-send-failure="">
      <InlineError message={reason} detail={detail} alignEnd>
        {actions && resend && (
          <button type="button" onClick={resend} className="shrink-0 rounded-item font-medium text-text hover:underline">
            {t("detail.resend")}
          </button>
        )}
      </InlineError>
    </div>
  );
}

/** Beside the bubble on hover or focus: copy, fork, rewind (both preview first). */
function MessageActions({
  session,
  index,
  turn,
  rewindTo,
  canFork,
  turnIds,
}: {
  session: Session;
  index: number;
  turn: Turn;
  rewindTo: number | undefined;
  canFork: boolean;
  turnIds: readonly string[] | undefined;
}) {
  const t = useT();
  const beginPreview = useExtras((s) => s.beginPreview);
  const [copied, copy] = useCopied("copy_message");
  // The group hugs the bubble on its right. Keep Fork in place when Rewind disappears.
  const reserveRewind = canFork && rewindTo === undefined;
  return (
    <div className={`flex shrink-0 ${reserveRewind ? "pr-act" : ""}`}>
      {turn.text && <IconButton icon={copied ? Check : Copy} label={t("history.copy")} small onClick={() => copy(turn.text)} />}
      {canFork && <IconButton icon={GitFork} label={t("history.fork")} small onClick={() => beginPreview({ id: session.id, turn: index, kind: "fork" }, turnIds)} />}
      {rewindTo !== undefined && <IconButton icon={Undo2} label={t("history.rewind")} small onClick={() => beginPreview({ id: session.id, turn: index, kind: "rewind", to: rewindTo }, turnIds)} />}
    </div>
  );
}
