import { Bot, Check, Copy, Eraser, GitFork, Goal, Minimize2, Square, Undo2 } from "lucide-react";
import { Fragment, useEffect, useRef } from "react";
import { WakeLine } from "../background/Rows";
import { Presence } from "../ui/Presence";
import "../styles/conversation.css";
import { switchFailureText } from "../../../shared/switch-failure";
import { live as hubLive } from "../data/live";
import { useSwitchError } from "../data/outbox";
import { endsInGroup } from "../data/process";
import { historyActions, type SessionCaps } from "../data/timeline";
import { useT } from "../i18n";
import { Markdown } from "../md/Markdown";
import { type Attention, clockTime, type Session, sampleStep } from "../shared";
import { useStore } from "../store";
import type { Transcript, Turn } from "../transcript";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { useCopied } from "../ui/useCopied";
import { ErrorCard } from "./ErrorCard";
import { useExtras } from "./extras";
import { answerStart } from "./final-answer";
import { useHistory } from "./History";
import { useOpened } from "./opened";
import { Letter } from "./Peers";
import type { GroupGap } from "./ProcessBlocks";
import { turnKey } from "./reading";
import { foldKeyOf } from "./ToolSteps";
import { entriesOf, SegmentView, segmentKey, segmentsOf } from "./TurnSegments";
import { WorkingLine } from "./WorkingLine";
import { YourMessage } from "./YourMessage";

/*
 * The conversation (components §6): one centered column. Your messages are bubbles on the right; the
 * agent's reply is plain text. A finished turn's process folds into one line “Worked for 2m 14s ›”,
 * while replies, async messages, and turn failures remain outside the fold (states.md §1).
 */

function failuresByTurn(list: Transcript["switchFailures"]): Map<number, NonNullable<Transcript["switchFailures"]>> {
  const failures = new Map<number, NonNullable<Transcript["switchFailures"]>>();
  for (const f of list ?? []) {
    const group = failures.get(f.before);
    if (group) group.push(f);
    else failures.set(f.before, [f]);
  }
  return failures;
}

export function Conversation({
  session,
  attention,
  transcript,
  live = true,
  online = true,
  caps,
  turnIds,
  interrupting = false,
  keepPlace,
}: {
  session: Session;
  attention: Attention;
  transcript: Transcript;
  /** The session is not closed. */
  live?: boolean;
  /** Its device and hub are in reach: out of reach, only an unsent message can still be deleted (states.md §1). */
  online?: boolean;
  caps?: SessionCaps | undefined;
  turnIds?: readonly string[] | undefined;
  /** This turn is being interrupted from here: the last line says so (flows §4). */
  interrupting?: boolean;
  /** Older turns went in above: the conversation keeps the reading place (ConversationScroll). */
  keepPlace: (delta: number) => void;
}) {
  const t = useT();
  const refused = useSwitchError(session.id);
  const inHistory = refused && transcript.switchFailures?.some((f) => f.input === refused.input);
  const receipts = useStore((s) => s.receipts[session.id]);
  const work = hubLive || session.backgroundCount !== undefined ? transcript.working : attention === "working" ? (transcript.working ?? sampleStep(transcript.turns.at(-1), session.since)) : undefined;
  const preview = useExtras((s) => (s.preview?.id === session.id ? s.preview : null));
  const last = transcript.turns.length - 1;
  const failures = failuresByTurn(transcript.switchFailures);
  const errorsAt = (i: number) => failures.get(i)?.map((f) => <SwitchError key={f.id} session={session} failure={f} />);
  // Retry here is the preview's: it plays the turn again in the sample. Connected to a hub there is no such
  // request yet, so the card offers none rather than one that only pretends.
  const retry = useStore((s) => s.simulate);
  const canRetry = live && online && !preview && hubLive === null;
  const canRetryInline = canRetry && attention === "error" && !transcript.rewound && !receipts?.length && !transcript.error;
  const history = useHistory(session, transcript.turns, keepPlace);
  const { rewindTo, canFork } = historyActions(turnIds, transcript.turns, caps, attention === "working");
  const removed = preview?.kind === "rewind" && preview.hub ? new Set(preview.hub.turns) : undefined;
  const affected = (i: number) => {
    if (!preview) return false;
    if (preview.kind === "fork") return i > preview.turn;
    return removed ? removed.has(turnIds?.[i] ?? "") : i >= preview.to;
  };
  const isLive = (turn: Turn, i: number) => (turn.terminal !== undefined ? !turn.terminal : turn.live === true || (i === last && attention === "working" && turn.took === undefined));
  const showWork = (live || work?.kind === "resuming_session") && online && work !== undefined && !transcript.startupBlocked && attention !== "needs_you" && attention !== "error";
  // Between two steps of a group the running turn's group line says so; a Working row below would flash in and out.
  const lastTurn = transcript.turns[last];
  const workInGroup = showWork && work.kind !== "resuming_session" && lastTurn !== undefined && isLive(lastTurn, last) && !lastTurn.stream && endsInGroup(entriesOf(lastTurn).at(-1));
  return (
    <div ref={history.column} className="flex flex-col gap-2 pt-3 pb-6">
      {history.marker}
      {transcript.forked && <ForkedFrom id={transcript.forked} />}
      {transcript.turns.slice(history.from).map((turn, offset) => {
        const i = history.from + offset;
        const liveTurn = isLive(turn, i);
        return (
          <Fragment key={turn.key ?? i}>
            {errorsAt(i)}
            <div className={affected(i) ? "affected flex flex-col" : "flex flex-col"} data-turn={i} data-turn-key={turnKey(turn, i)}>
              <TurnView
                session={session}
                index={i}
                turn={turn}
                live={liveTurn}
                pending={i === last && (attention === "error" ? transcript.error !== undefined : attention === "needs_you" && !turn.terminal)}
                gap={i === last && workInGroup ? { interrupting } : undefined}
                canReplyAsync={live && online && !preview}
                actions={turn.unsent ? live && !preview : live && online && !liveTurn && !preview && !turn.sending}
                rewindTo={rewindTo(i)}
                canFork={canFork(i)}
                turnIds={turnIds}
                onRetry={canRetryInline && i === last ? () => retry(session.id, "running") : undefined}
              />
            </div>
            {preview && i === preview.turn && i < last && <PreviewMark kind={preview.kind} />}
          </Fragment>
        );
      })}
      {errorsAt(last + 1)}
      {transcript.rewound && (
        <div className="flex items-center gap-1 text-caption text-text3">
          <Icon icon={Undo2} className="size-icon-sm" />
          <span>{t("history.rewound", { time: clockTime(transcript.rewound, useStore.getState().snap.time_zone) })}</span>
        </div>
      )}
      {receipts?.map((r) => (
        <div key={r} className="flex items-center gap-1 text-caption text-text3">
          <Icon icon={Check} className="size-icon-sm" />
          <span>{r}</span>
        </div>
      ))}
      {showWork && !workInGroup && <WorkingLine work={work} interrupting={interrupting} />}
      {/* History replaces the local refusal immediately. Only a dismissal should animate out. */}
      {!inHistory && <Presence className="error-in conversation-error">{refused && <SwitchError session={session} failure={refused} />}</Presence>}
      <Presence className="error-in conversation-error">
        {attention === "error" && transcript.error && <ErrorCard session={session} error={transcript.error} onRetry={canRetry ? () => retry(session.id, "running") : undefined} />}
      </Presence>
    </div>
  );
}

function SwitchError({ session, failure }: { session: Session; failure: { model: string; previous?: string; reason: string } }) {
  const t = useT();
  const { model, previous, reason } = failure;
  const message = switchFailureText(t, model || t("detail.models.default"), reason, previous === "" ? t("detail.models.default") : previous);
  return (
    <div data-switch-failure="">
      <ErrorCard session={session} error={{ code: "service_switch_failed", detail: [reason] }} message={message} />
    </div>
  );
}

/** The divider stays below the selected turn, even when a rewind skips automatic turns. */
function PreviewMark({ kind }: { kind: "rewind" | "fork" }) {
  const t = useT();
  return (
    <div className={`preview-mark flex items-center gap-1 text-caption ${kind === "rewind" ? "text-err" : "text-text2"}`}>
      <Icon icon={kind === "rewind" ? Undo2 : GitFork} className="size-icon-sm" />
      <span>{t(kind === "rewind" ? "history.rewind" : "history.fork")}</span>
      <span className={`flex-1 border-t ${kind === "rewind" ? "border-err" : "border-hair"}`} />
    </div>
  );
}

/** A fork's first line: where it came from; the name opens that session. */
function ForkedFrom({ id }: { id: string }) {
  const t = useT();
  const from = useStore((s) => s.snap.sessions.find((x) => x.id === id) ?? s.snap.archived.find((x) => x.id === id));
  const open = useStore((s) => s.openSession);
  if (!from) return null;
  const [before, after] = t("history.forked", { title: "\u0000" }).split("\u0000");
  return (
    <div className="flex items-center gap-tight text-caption text-text3">
      <Icon icon={GitFork} className="size-icon-sm" />
      <span className="min-w-0 truncate">
        {before}
        <button type="button" onClick={() => open(from.id)} className="rounded-item text-text2 outline-none hover:text-text focus-visible:underline">
          {from.title}
        </button>
        {after}
      </span>
    </div>
  );
}

function TurnView({
  session,
  index,
  turn,
  live,
  pending,
  gap,
  canReplyAsync,
  actions,
  rewindTo,
  canFork,
  turnIds,
  onRetry,
}: {
  session: Session;
  index: number;
  turn: Turn;
  live: boolean;
  /** It still waits for an answer, or the session's error card stands below it. */
  pending: boolean;
  gap: GroupGap | undefined;
  canReplyAsync: boolean;
  actions: boolean;
  rewindTo: number | undefined;
  canFork: boolean;
  turnIds: readonly string[] | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const id = session.id;
  const foldKey = foldKeyOf(id, index, turn);
  const foldOpen = useOpened((s) => s.open[foldKey] === true);
  const toggleFold = useOpened((s) => s.toggle);
  const turnRef = useRef<HTMLDivElement>(null);
  const tookRef = useRef<HTMLButtonElement>(null);
  const entries = entriesOf(turn);
  const { segments, firstFoldKey, lastReplyIndex } = segmentsOf(entries);
  const canFold = !live && turn.took !== undefined && firstFoldKey !== undefined;
  const reply = turn.reply ?? [];
  const hasCopyableReply = reply.some((b) => "md" in b || "plan" in b);
  const finished = !live && !pending && (turn.completed ?? (turn.took !== undefined && !turn.stopped && !turn.turnFailed));
  const answer = finished ? answerStart(segments) : -1;
  const hasTail = Boolean((turn.stream && live) || turn.ops?.length || turn.stopped || turn.turnFailed);

  useEffect(() => {
    const node = turnRef.current;
    if (!node || !canFold || !foldOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      toggleFold(foldKey);
      tookRef.current?.focus({ preventScroll: true });
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, [canFold, foldOpen, foldKey, toggleFold]);

  return (
    <div ref={turnRef} className="turn-blocks group/reply relative flex flex-col gap-2">
      {turn.wake && <WakeLine wake={turn.wake} />}
      {turn.command ? (
        <CommandLine turn={turn} />
      ) : (
        (turn.from.kind === "letter" || !turn.auto) && (
          <div data-prompt="">
            {turn.from.kind === "letter" ? (
              <Letter turn={turn} anchor={`letter:${turn.key ?? index}`} />
            ) : (
              <YourMessage session={session} index={index} turn={turn} actions={actions} rewindTo={rewindTo} canFork={canFork} turnIds={turnIds} />
            )}
          </div>
        )
      )}
      {segments.map((seg, i) => (
        <SegmentView
          key={segmentKey(seg, id, index, turn)}
          seg={seg}
          session={session}
          index={index}
          turn={turn}
          turnIds={turnIds}
          current={live && i === segments.length - 1 && !turn.stream}
          gap={gap}
          canFold={canFold}
          foldKey={foldKey}
          foldOpen={foldOpen}
          firstFoldKey={firstFoldKey}
          tookRef={tookRef}
          lastReplyIndex={lastReplyIndex}
          answer={i === answer}
          hasTail={hasTail}
          canReplyAsync={canReplyAsync}
          onRetry={onRetry}
        />
      ))}
      {turn.stream && live && <Markdown text={turn.stream} live />}
      {turn.ops?.map((op) => (
        <OpLine key={op.at + op.what} op={op} />
      ))}
      {turn.turnFailed && <ErrorCard session={session} error={turn.turnFailed} onRetry={onRetry} />}
      {turn.stopped && <StoppedLine stopped={turn.stopped} />}
      {!live && hasCopyableReply && <CopyReply turn={turn} />}
    </div>
  );
}

/** How an interrupt ended the turn (flows §4, fixtures/events.md E5). */
function StoppedLine({ stopped }: { stopped: NonNullable<Turn["stopped"]> }) {
  const t = useT();
  return (
    <div className="flex items-center gap-1 text-caption text-text3" data-stopped={stopped}>
      <Icon icon={Square} className="size-icon-sm" />
      <span className="min-w-0 truncate">{t(stopped === "interrupted" ? "detail.interrupted" : "detail.interruptUnconfirmed")}</span>
    </div>
  );
}

/** At the end of a reply, while the pointer is on it: copy the whole reply as the agent wrote it (Markdown). */
function CopyReply({ turn }: { turn: Turn }) {
  const t = useT();
  const [copied, copy] = useCopied("copy_reply");
  const text = (turn.reply ?? []).flatMap((b) => ("md" in b ? [b.md] : "plan" in b ? [b.plan.markdown] : [])).join("\n\n");
  return (
    <div className="absolute top-full left-0 flex pt-tight opacity-0 group-hover/reply:opacity-100 group-focus-within/reply:opacity-100" data-copy-reply="">
      <IconButton icon={copied ? Check : Copy} label={t("detail.copyReply")} small onClick={() => copy(text)} />
    </div>
  );
}

/** /compact, /clear, /goal: a quiet line across the column, no bubble. */
function CommandLine({ turn }: { turn: Turn }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const text = turn.command === "goal" ? (turn.text ? t("slash.goal", { text: turn.text }) : t("slash.goalCleared")) : t(turn.command === "compact" ? "slash.compact" : "slash.clear");
  return (
    <div data-command={turn.command} className="flex items-center gap-1 text-caption text-text3">
      <span className="h-px flex-1 bg-hair" />
      <Icon icon={turn.command === "goal" ? Goal : turn.command === "clear" ? Eraser : Minimize2} className="size-icon-sm" />
      <span className="max-w-4/5 truncate">{text}</span>
      <span>· {clockTime(turn.from.at, zone)}</span>
      <span className="h-px flex-1 bg-hair" />
    </div>
  );
}

/** What another session's agent did to this one (components §6 changed by another session). */
function OpLine({ op }: { op: { session: string; at: string; what: string } }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const from = useStore((s) => s.snap.sessions.find((x) => x.id === op.session) ?? s.snap.archived.find((x) => x.id === op.session));
  const open = useStore((s) => s.openSession);
  const [before, after] = t("ops.by", { session: "\u0000", what: op.what }).split("\u0000");
  return (
    <div data-op="" className="flex items-start gap-tight text-caption text-text3">
      <span className="caption-line flex shrink-0 items-center">
        <Icon icon={Bot} className="size-icon-sm" />
      </span>
      <span className="min-w-0">
        {before}
        {from ? (
          <button type="button" onClick={() => open(from.id)} className="rounded-item text-text2 outline-none hover:text-text focus-visible:underline">
            {from.title}
          </button>
        ) : (
          op.session
        )}
        {after} <span className="whitespace-nowrap">· {clockTime(op.at, zone)}</span>
      </span>
    </div>
  );
}
