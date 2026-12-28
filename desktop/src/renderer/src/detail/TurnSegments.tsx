// Turn segment layout, async message footers, and interaction receipts for `Conversation.tsx`.

import { AlertCircle, Check, Clock, Reply } from "lucide-react";
import type { RefObject } from "react";
import { asyncAllowsReply, asyncKey, useAsyncState } from "../data/async-replies";
import { pinnedStep } from "../data/process";
import { useT } from "../i18n";
import { clockTime, type Session, type Translate } from "../shared";
import { useStore } from "../store";
import type { AsyncMessageInfo, ProcessItem, Receipt, Turn, TurnEntry } from "../transcript";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { BlockView } from "./Blocks";
import { Letter } from "./Peers";
import { type GroupGap, ProcessBlocks } from "./ProcessBlocks";
import { FoldToggle, ProcessItemView, stepKeyOf } from "./ToolSteps";
import { YourMessage } from "./YourMessage";

export type TurnSegment =
  | { kind: "fold"; key: string; items: { at: number; item: ProcessItem }[] }
  | { kind: "pinned"; at: number; item: ProcessItem }
  | { kind: "receipt"; receipt: Receipt }
  | { kind: "user"; message: NonNullable<Extract<TurnEntry, { kind: "user" }>["message"]> }
  | { kind: "reply"; index: number; id?: string | undefined; block: NonNullable<Turn["reply"]>[number]; live?: boolean | undefined; async?: AsyncMessageInfo | undefined };

export function entriesOf(turn: Turn): TurnEntry[] {
  if (turn.entries) return turn.entries;
  const list: TurnEntry[] = [];
  for (const item of turn.steps ?? []) list.push({ kind: "process", item });
  for (const receipt of turn.receipts ?? []) list.push({ kind: "receipt", receipt });
  for (const block of turn.reply ?? []) list.push({ kind: "reply", block });
  return list;
}

export function segmentsOf(entries: readonly TurnEntry[]): { segments: TurnSegment[]; firstFoldKey: string | undefined; lastReplyIndex: number } {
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

/** The segment a final answer starts with: the first of the last replies that follow each other. */
export function answerStart(segments: readonly TurnSegment[]): number {
  const isAnswer = (seg: TurnSegment | undefined) => seg?.kind === "reply" && ("md" in seg.block || "plan" in seg.block);
  let start = segments.findLastIndex((seg) => seg.kind === "reply");
  if (!isAnswer(segments[start])) return -1;
  while (isAnswer(segments[start - 1])) start--;
  return start;
}

export function segmentKey(seg: TurnSegment, id: string, index: number, turn: Turn): string {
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

function AsyncStatusLine({ state, hasQuestions }: { state: NonNullable<AsyncMessageInfo["replyState"]>; hasQuestions: boolean }) {
  const t = useT();
  const icon = state === "answered" ? Check : state === "queued" || state === "sending" ? Clock : AlertCircle;
  const label =
    state === "queued"
      ? t(hasQuestions ? "async.queued" : "async.replyQueued")
      : state === "sending"
        ? t("async.sending")
        : state === "answered"
          ? t(hasQuestions ? "async.answered" : "async.replied")
          : state === "unconfirmed"
            ? t("async.unconfirmed")
            : t("async.sendFailed");
  return (
    <div className="flex items-center gap-tight text-caption text-text3" data-async-status={state}>
      <Icon icon={icon} className="size-icon-sm" />
      <span>{label}</span>
    </div>
  );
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
  const canReply = interactive && asyncAllowsReply(state);

  if (!state && !canReply) return null;
  const showReply = canReply && !hasQuestions;
  const showReopen = canReply && hasQuestions && dismissed;
  if (!state && !showReply && !showReopen) return null;

  return (
    <div className="flex flex-col gap-tight">
      {state && <AsyncStatusLine state={state} hasQuestions={hasQuestions} />}
      {showReply && (
        <button
          type="button"
          data-async-reply={info.itemId}
          onClick={() => openReply(session.id, info.itemId, info.text)}
          className="flex h-row items-center gap-tight self-start rounded-item px-1 text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          <Icon icon={Reply} className="size-icon-sm" />
          <span>{t("async.reply")}</span>
        </button>
      )}
      {showReopen && (
        <button
          type="button"
          data-async-reopen={info.itemId}
          onClick={() => reopenQuestion(session.id, info.itemId)}
          className="flex h-row items-center gap-tight self-start rounded-item px-1 text-caption text-text2 outline-none hover:bg-fill hover:text-text focus-visible:inset-ring focus-visible:inset-ring-ring"
        >
          <Icon icon={Reply} className="size-icon-sm" />
          <span>{t("async.answer")}</span>
        </button>
      )}
    </div>
  );
}

export function SegmentView({
  seg,
  session,
  index,
  turn,
  turnIds,
  current,
  gap,
  canFold,
  foldKey,
  foldOpen,
  firstFoldKey,
  tookRef,
  lastReplyIndex,
  answer,
  hasTail,
  canReplyAsync,
  onRetry,
}: {
  seg: TurnSegment;
  session: Session;
  index: number;
  turn: Turn;
  turnIds: readonly string[] | undefined;
  /** This segment ends a running turn, so its last process group shows the current step. */
  current: boolean;
  /** Set on the current segment while the running turn is between two steps. */
  gap: GroupGap | undefined;
  canFold: boolean;
  foldKey: string;
  foldOpen: boolean;
  firstFoldKey: string | undefined;
  tookRef: RefObject<HTMLButtonElement | null>;
  lastReplyIndex: number;
  /** The finished turn's final answer starts here: the conversation opens at it (`ConversationScroll`). */
  answer: boolean;
  hasTail: boolean;
  canReplyAsync: boolean;
  onRetry?: (() => void) | undefined;
}) {
  const id = session.id;
  if (seg.kind === "fold") {
    const rows = <ProcessBlocks id={id} index={index} turn={turn} rows={seg.items.map(({ at, item }) => ({ at, step: item }))} live={current} gap={current ? gap : undefined} />;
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
          <YourMessage session={session} index={index} turn={steeredTurn} actions={false} rewindTo={undefined} canFork={false} turnIds={turnIds} />
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-tight" data-async-message={seg.async ? seg.async.itemId : undefined} data-answer={answer ? "" : undefined}>
      <BlockView session={session} block={seg.block} live={seg.live} onRetry={!hasTail && seg.index === lastReplyIndex ? onRetry : undefined} />
      {seg.async && <AsyncMessageFooter session={session} info={seg.async} interactive={canReplyAsync} />}
    </div>
  );
}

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
    case "questions":
      return t("card.answered");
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

function receiptWhere(t: Translate, by: Receipt["by"], agent: Session["agent"]): string | null {
  switch (by.kind) {
    case "device":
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

/** A card's receipt in the turn it came in (components §6 receipts): what was decided · where · when. */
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
    <div className="flex items-start gap-1 text-caption text-text3" data-receipt={receipt.id}>
      {/* The mark stays centred on the first line, above any question rows. */}
      <span className="caption-line flex shrink-0 items-center">
        <Icon icon={Check} className="size-icon-sm" />
      </span>
      <div className="flex min-w-0 flex-col gap-tight">
        <span className="min-w-0 truncate">
          {before}
          {after !== undefined && (
            <button type="button" disabled={!from} onClick={() => from && open(from.id)} className="rounded-item text-text2 outline-none hover:text-text focus-visible:underline">
              {from?.title ?? t("card.byOtherDevice")}
            </button>
          )}
          {after}
        </span>
        {receipt.what.kind === "questions" &&
          receipt.what.rows.map((row) => (
            // Each question, then what was answered; a skipped one reads “Not answered”.
            <span key={row.id} className="min-w-0 break-words select-text" data-receipt-question="">
              {row.question}
              {"  "}
              <span className="text-text2">{row.answer ?? t("card.notAnswered")}</span>
            </span>
          ))}
      </div>
    </div>
  );
}
