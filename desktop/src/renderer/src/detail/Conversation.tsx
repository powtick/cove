import { Bot, Check, Clock, Copy, Eraser, GitFork, Goal, Minimize2, Reply, Square, Undo2 } from "lucide-react";
import { Fragment, useEffect, useRef } from "react";
import { WakeLine } from "../background/Rows";
import { Presence } from "../ui/Presence";
import "../styles/conversation.css";
import { switchFailureText } from "../../../shared/switch-failure";
import { asyncKey, useAsyncState } from "../data/async-replies";
import { live as hubLive } from "../data/live";
import { useSwitchError } from "../data/outbox";
import { pinnedStep } from "../data/process";
import { historyActions, type SessionCaps } from "../data/timeline";
import { useT } from "../i18n";
import { Markdown } from "../md/Markdown";
import { type Attention, clockTime, type Session, sampleStep, type Translate } from "../shared";
import { useStore } from "../store";
import type { AsyncMessageInfo, ProcessItem, Receipt, Transcript, Turn, TurnEntry } from "../transcript";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { useCopied } from "../ui/useCopied";
import { BlockView } from "./Blocks";
import { ErrorCard } from "./ErrorCard";
import { useExtras } from "./extras";
import { useHistory } from "./History";
import { useOpened } from "./opened";
import { Letter } from "./Peers";
import { turnKey } from "./reading";
import { FoldToggle, foldKeyOf, ProcessItemView, stepKeyOf } from "./ToolSteps";
import { WorkingLine } from "./WorkingLine";
import { YourMessage } from "./YourMessage";

/*
 * The conversation (components §6): one centered column. Your messages are bubbles on the right; the
 * agent's reply is plain text. A finished turn's tool calls fold into one line “Worked for 2m 14s ›”,
 * and a turn that changed files ends with a change card. While working, the last line says what is
 * happening and for how long, a highlight sweeping across its words; the dot does not spin. A failure
 * renders an error card where it happened inside its turn, or at the end as a fallback (states.md §1).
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
  const { canRewind, canFork } = historyActions(turnIds, last, caps, attention === "working");
  return (
    <div ref={history.column} className="flex flex-col gap-2 pt-3 pb-6">
      {history.marker}
      {transcript.forked && <ForkedFrom id={transcript.forked} />}
      {transcript.turns.slice(history.from).map((turn, offset) => {
        const i = history.from + offset;
        const liveTurn = turn.terminal !== undefined ? !turn.terminal : turn.live === true || (i === last && attention === "working" && turn.took === undefined);
        return (
          <Fragment key={turn.key ?? i}>
            {errorsAt(i)}
            <div className={preview && i > preview.turn ? "affected flex flex-col" : "flex flex-col"} data-turn={i} data-turn-key={turnKey(turn, i)}>
              <TurnView
                session={session}
                index={i}
                turn={turn}
                live={liveTurn}
                canReplyAsync={live && online && !preview}
                actions={turn.unsent ? live && !preview : live && online && !liveTurn && !preview && !turn.sending}
                canRewind={canRewind(i)}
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
      {(live || work?.kind === "resuming_session") && online && work && !transcript.startupBlocked && attention !== "needs_you" && attention !== "error" && (
        <WorkingLine work={work} interrupting={interrupting} />
      )}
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

/** Where a rewind or a fork would cut: the turns below it are the ones affected (faded). */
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

type TurnSegment =
  | { kind: "fold"; key: string; items: { at: number; item: ProcessItem }[] }
  | { kind: "pinned"; at: number; item: ProcessItem }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "user"; message: NonNullable<Extract<TurnEntry, { kind: "user" }>["message"]> }
  | { kind: "reply"; index: number; id?: string | undefined; block: NonNullable<Turn["reply"]>[number]; live?: boolean | undefined; async?: AsyncMessageInfo | undefined };

function entriesOf(turn: Turn): TurnEntry[] {
  if (turn.entries) return turn.entries;
  const list: TurnEntry[] = [];
  for (const item of turn.steps ?? []) list.push({ kind: "process", item });
  for (const receipt of turn.receipts ?? []) list.push({ kind: "receipt", receipt });
  for (const block of turn.reply ?? []) list.push({ kind: "reply", block });
  return list;
}

function segmentsOf(entries: readonly TurnEntry[]): { segments: TurnSegment[]; firstFoldKey: string | undefined; lastReplyIndex: number } {
  const segments: TurnSegment[] = [];
  let processIndex = 0;
  let replyIndex = 0;
  let firstFoldKey: string | undefined;
  let lastReplyIndex = -1;
  for (const entry of entries) {
    if (entry.kind === "process") {
      const at = processIndex++;
      if (pinnedStep(entry.item)) {
        segments.push({ kind: "pinned", at, item: entry.item });
      } else {
        const prev = segments.at(-1);
        if (prev?.kind === "fold") {
          prev.items.push({ at, item: entry.item });
        } else {
          const key = entry.item.id ? `fold:${entry.item.id}` : `fold:${at}`;
          firstFoldKey ??= key;
          segments.push({ kind: "fold", key, items: [{ at, item: entry.item }] });
        }
      }
      continue;
    }
    if (entry.kind === "receipt") {
      segments.push({ kind: "receipt", receipt: entry.receipt });
      continue;
    }
    if (entry.kind === "user") {
      segments.push({ kind: "user", message: entry.message });
      continue;
    }
    lastReplyIndex = replyIndex;
    segments.push({ kind: "reply", index: replyIndex++, id: entry.id, block: entry.block, live: entry.live, async: entry.async });
  }
  return { segments, firstFoldKey, lastReplyIndex };
}

function AsyncMessageFooter({ session, info, interactive }: { session: Session; info: AsyncMessageInfo; interactive: boolean }) {
  const t = useT();
  const k = asyncKey(session.id, info.itemId);
  const localReceipt = useAsyncState((s) => s.localReceipts[k]);
  const dismissed = useAsyncState((s) => s.dismissed[k] === true);
  const openReply = useAsyncState((s) => s.openReply);
  const reopenQuestion = useAsyncState((s) => s.reopenQuestion);
  const state = info.replyState ?? localReceipt;
  const hasQuestions = Boolean(info.questions?.length);

  if (state === "queued") {
    return (
      <div className="flex items-center gap-tight text-caption text-text3" data-async-status="queued">
        <Icon icon={Clock} className="size-icon-sm" />
        <span>{t(hasQuestions ? "async.queued" : "async.replyQueued")}</span>
      </div>
    );
  }
  if (state === "sending") {
    return (
      <div className="flex items-center gap-tight text-caption text-text3" data-async-status="sending">
        <Icon icon={Clock} className="size-icon-sm" />
        <span>{t("async.sending")}</span>
      </div>
    );
  }
  if (state === "answered") {
    return (
      <div className="flex items-center gap-tight text-caption text-text3" data-async-status="answered">
        <Icon icon={Check} className="size-icon-sm" />
        <span>{t(hasQuestions ? "async.answered" : "async.replied")}</span>
      </div>
    );
  }
  if (!interactive) return null;
  if (!hasQuestions) {
    return (
      <button
        type="button"
        data-async-reply={info.itemId}
        onClick={() => openReply(session.id, info.itemId, info.text)}
        className="flex h-row items-center gap-tight self-start rounded-item px-1 text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={Reply} className="size-icon-sm" />
        <span>{t("async.reply")}</span>
      </button>
    );
  }
  if (!dismissed) return null;
  return (
    <button
      type="button"
      data-async-reopen={info.itemId}
      onClick={() => reopenQuestion(session.id, info.itemId)}
      className="flex h-row items-center gap-tight self-start rounded-item px-1 text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
    >
      <Icon icon={Reply} className="size-icon-sm" />
      <span>{t("async.answer")}</span>
    </button>
  );
}

function SegmentView({
  seg,
  session,
  index,
  turn,
  turnIds,
  canFold,
  foldKey,
  foldOpen,
  firstFoldKey,
  tookRef,
  lastReplyIndex,
  hasTail,
  canReplyAsync,
  onRetry,
}: {
  seg: TurnSegment;
  session: Session;
  index: number;
  turn: Turn;
  turnIds: readonly string[] | undefined;
  canFold: boolean;
  foldKey: string;
  foldOpen: boolean;
  firstFoldKey: string | undefined;
  tookRef: React.RefObject<HTMLButtonElement | null>;
  lastReplyIndex: number;
  hasTail: boolean;
  canReplyAsync: boolean;
  onRetry?: (() => void) | undefined;
}) {
  const id = session.id;
  if (seg.kind === "fold") {
    const rows = seg.items.map(({ at, item }) => <ProcessItemView key={stepKeyOf(id, index, turn, item, at)} id={id} index={index} turn={turn} step={item} at={at} />);
    if (!canFold) return <div className="flex flex-col">{rows}</div>;
    return (
      <div className="flex flex-col">
        {seg.key === firstFoldKey && turn.took !== undefined && <FoldToggle foldKey={foldKey} took={turn.took} buttonRef={tookRef} />}
        <Presence className="step-detail">{foldOpen && rows}</Presence>
      </div>
    );
  }
  if (seg.kind === "pinned") return <ProcessItemView id={id} index={index} turn={turn} step={seg.item} at={seg.at} />;
  if (seg.kind === "receipt") return <ReceiptLine session={session} receipt={seg.receipt} />;
  if (seg.kind === "user") {
    const steeredTurn: Turn = {
      key: seg.message.id,
      from: seg.message.from,
      text: seg.message.text,
      ...(seg.message.attachments ? { attachments: seg.message.attachments } : {}),
    };
    return (
      <div data-prompt="" data-steered="">
        {seg.message.from.kind === "letter" ? (
          <Letter turn={steeredTurn} anchor={`letter:${seg.message.id}`} />
        ) : (
          <YourMessage session={session} index={index} turn={steeredTurn} actions={false} canRewind={false} canFork={false} turnIds={turnIds} />
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-tight" data-async-message={seg.async ? seg.async.itemId : undefined}>
      <BlockView session={session} block={seg.block} live={seg.live} onRetry={!hasTail && seg.index === lastReplyIndex ? onRetry : undefined} />
      {seg.async && <AsyncMessageFooter session={session} info={seg.async} interactive={canReplyAsync} />}
    </div>
  );
}

function segmentKey(seg: TurnSegment, id: string, index: number, turn: Turn): string {
  switch (seg.kind) {
    case "fold":
      return seg.key;
    case "pinned":
      return stepKeyOf(id, index, turn, seg.item, seg.at);
    case "receipt":
      return seg.receipt.id;
    case "user":
      return seg.message.id;
    case "reply":
      return seg.id ?? `reply-${seg.index}`;
  }
}

function TurnView({
  session,
  index,
  turn,
  live,
  canReplyAsync,
  actions,
  canRewind,
  canFork,
  turnIds,
  onRetry,
}: {
  session: Session;
  index: number;
  turn: Turn;
  live: boolean;
  canReplyAsync: boolean;
  actions: boolean;
  canRewind: boolean;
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
  const hasTail = Boolean((turn.stream && live) || turn.ops?.length || turn.stopped);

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
              <YourMessage session={session} index={index} turn={turn} actions={actions} canRewind={canRewind} canFork={canFork} turnIds={turnIds} />
            )}
          </div>
        )
      )}
      {segments.map((seg) => (
        <SegmentView
          key={segmentKey(seg, id, index, turn)}
          seg={seg}
          session={session}
          index={index}
          turn={turn}
          turnIds={turnIds}
          canFold={canFold}
          foldKey={foldKey}
          foldOpen={foldOpen}
          firstFoldKey={firstFoldKey}
          tookRef={tookRef}
          lastReplyIndex={lastReplyIndex}
          hasTail={hasTail}
          canReplyAsync={canReplyAsync}
          onRetry={onRetry}
        />
      ))}
      {turn.stream && live && <Markdown text={turn.stream} live />}
      {turn.ops?.map((op) => (
        <OpLine key={op.at + op.what} op={op} />
      ))}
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

/** What a receipt says was decided, as the card it settled said it. */
function receiptWhat(t: Translate, what: Receipt["what"]): string {
  switch (what.kind) {
    case "allowedOnce":
      return t("detail.allowedOnce");
    case "allowedScope":
      return t("detail.allowedScope", { scope: what.scope });
    case "denied":
      return what.note ? t("card.deniedWith", { note: what.note }) : t("detail.denied");
    case "answered":
      return t("detail.answered", { choice: what.choice });
    case "answeredInTerminal":
      return t("card.answered");
    case "answeredMany":
      return t("detail.answeredMany", { n: what.n });
    case "notAnswered":
      return t("card.notAnswered");
    case "filled":
      return t("form.filled", { title: what.title });
    case "changesRequested":
      return t("detail.changesRequested");
    case "cancelled":
      return what.reason ? t(`card.cancellation.${what.reason}`) : t("card.cancelled");
  }
}

/** Where a receipt says it was decided; null when it is not known (the line has no source then), NUL where a session's title goes. */
function receiptWhere(t: Translate, by: Receipt["by"], agent: Session["agent"]): string | null {
  switch (by.kind) {
    case "device":
      // A device no longer in the domain has no name to give: another device, as when none was stamped.
      if (!by.device) return t("card.byOtherDevice");
      return by.notification ? t("card.byNotification", { device: by.device }) : by.device;
    case "otherDevice":
      return t("card.byOtherDevice");
    case "terminal":
      return t("detail.terminal");
    case "agent":
      return t(`agent.${agent}`);
    case "timeout":
      return t("card.byTimeout");
    case "session":
      return "\u0000";
    case "unknown":
      return null;
  }
}

/**
 * A card's receipt in the turn it came in (components §6 receipts): what was decided · where · when. Where is
 * the end that decided it; another session's agent is its title, which opens it.
 */
function ReceiptLine({ session, receipt }: { session: Session; receipt: Receipt }) {
  const t = useT();
  const zone = useStore((s) => s.snap.time_zone);
  const open = useStore((s) => s.openSession);
  const by = receipt.by;
  const from = useStore((s) => (by.kind === "session" ? (s.snap.sessions.find((x) => x.id === by.session) ?? s.snap.archived.find((x) => x.id === by.session)) : undefined));
  const what = receiptWhat(t, receipt.what);
  const time = clockTime(receipt.at, zone);
  const where = receiptWhere(t, by, session.agent);
  const text = receipt.what.kind === "cancelled" ? what : where === null ? t("card.receiptAt", { choice: what, time }) : t("detail.receipt", { choice: what, device: where, time });
  const [before, after] = text.split("\u0000");
  return (
    <div className="flex items-center gap-1 text-caption text-text3" data-receipt={receipt.id}>
      <Icon icon={Check} className="size-icon-sm" />
      <span className="min-w-0 truncate">
        {before}
        {after !== undefined && (
          <button type="button" disabled={!from} onClick={() => from && open(from.id)} className="rounded-item text-text2 outline-none hover:text-text focus-visible:underline">
            {from?.title ?? t("card.byOtherDevice")}
          </button>
        )}
        {after}
      </span>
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

/**
 * What another session's agent did to this one (components §6 changed by another session): who, what, when; the name opens it.
 * Too long for the column it wraps, never cut: what changed and when stay readable.
 */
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
