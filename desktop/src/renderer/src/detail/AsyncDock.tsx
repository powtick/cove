import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleHelp, PenLine, Reply, X } from "lucide-react";
import { useContext, useEffect, useRef } from "react";
import { runDetached } from "../../../shared/detached";
import type { AsyncMessageInfo, AsyncQuestionItem } from "../conversation";
import { asyncAllowsReply, asyncKey, EMPTY_ANSWER, formatAsyncAnswer, useAsyncState } from "../data/async-replies";
import { sendAsyncReply } from "../data/async-send";
import { sendFailure } from "../data/messages";
import type { SessionCaps } from "../data/timeline";
import { useT } from "../i18n";
import type { Session } from "../shared";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { Button, HeadButton } from "./CardParts";

import { Questions } from "./QuestionScope";

function AnswerError({ session, error }: { session: Session; error: string }) {
  const t = useT();
  const machine = useStore((s) => s.snap.machines.find((m) => m.id === session.machine)?.name ?? session.machine);
  if (error === "unconfirmed") return t("async.unconfirmed");
  if (error === "failed" || error === "send_failed") return t("async.sendFailed");
  return sendFailure(t, error, { machine, agent: t(`agent.${session.agent}`) });
}

interface AsyncDockProps {
  session: Session;
  questions: readonly AsyncMessageInfo[] | undefined;
  hasBlockingCard: boolean;
  canCompose: boolean;
  working: boolean;
  caps: SessionCaps | undefined;
}

/**
 * Non-blocking async dock above the composer (Codex `delivery: "async"`):
 * - Blocking interaction cards always take priority; selections & drafts stay preserved underneath.
 * - Never touches or pollutes the main composer draft, never disables the composer, never ends the turn.
 */
export function AsyncDock({ session, questions, hasBlockingCard, canCompose, working, caps }: AsyncDockProps) {
  const replyTarget = useAsyncState((s) => s.replyTarget[session.id]);
  const scope = useContext(Questions);
  const localReceipts = useAsyncState((s) => s.localReceipts);

  if (hasBlockingCard || !canCompose) return null;

  if (replyTarget) {
    return (
      <AsyncReplyCard
        key={replyTarget.itemId}
        session={session}
        itemId={replyTarget.itemId}
        preview={replyTarget.text}
        working={working}
        canSteer={caps?.steer === true && !caps.queueJoinsTurn}
        canQueue={caps?.queue !== false}
      />
    );
  }

  const available = questions?.filter((q) => {
    const k = asyncKey(session.id, q.itemId);
    return asyncAllowsReply(q.replyState ?? localReceipts[k]) && scope.visible(q.itemId);
  });
  const active = available?.find((q) => q.itemId === scope.target) ?? available?.at(-1);

  if (!active?.questions?.length) return null;

  return (
    <AsyncQuestionCard
      session={session}
      itemId={active.itemId}
      questions={active.questions}
      working={working}
      canSteer={caps?.steer === true && !caps.queueJoinsTurn}
      canQueue={caps?.queue !== false}
    />
  );
}

function AsyncReplyCard({ session, itemId, preview, working, canSteer, canQueue }: { session: Session; itemId: string; preview: string; working: boolean; canSteer: boolean; canQueue: boolean }) {
  const t = useT();
  const k = asyncKey(session.id, itemId);
  const draft = useAsyncState((s) => s.replyDrafts[k] ?? "");
  const submitting = useAsyncState((s) => s.submitting[k] === true);
  const error = useAsyncState((s) => s.errors[k]);
  const closeReply = useAsyncState((s) => s.closeReply);
  const setReplyDraft = useAsyncState((s) => s.setReplyDraft);
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fieldRef.current?.focus({ preventScroll: true });
  }, []);

  const send = () => {
    if (!draft.trim() || submitting) return;
    runDetached("async.reply", sendAsyncReply({ sessionId: session.id, itemId, text: draft, canSteer, canQueue, working }));
  };

  return (
    <section
      aria-label={t("detail.replyTo", { agent: t(`agent.${session.agent}`) })}
      data-async-reply-card=""
      className="flex shrink-0 flex-col gap-1 rounded-ask bg-surface px-2 pt-card-top pb-card-bottom shadow-dock-pair"
    >
      <div className="flex h-act items-center gap-tight text-caption text-text2">
        <Icon icon={Reply} className="size-icon-sm shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("detail.replyTo", { agent: t(`agent.${session.agent}`) })}</span>
        <HeadButton icon={X} label={t("a11y.close")} onClick={() => closeReply(session.id)} />
      </div>
      <div className="truncate text-caption text-text2">{preview}</div>
      {error && (
        <div className="text-caption text-err" data-async-error={error === "unconfirmed" ? "unconfirmed" : "failed"}>
          <AnswerError session={session} error={error} />
        </div>
      )}
      <div className="flex items-center gap-1 border-t border-hair pt-1">
        <Icon icon={PenLine} className="size-icon-sm shrink-0 text-text3" />
        <textarea
          ref={fieldRef}
          rows={1}
          disabled={submitting}
          value={draft}
          aria-label={t("async.replyPlaceholder")}
          // design-lint: allow H13 (non-blocking async reply field, states.md §4)
          placeholder={t("async.replyPlaceholder")}
          onChange={(e) => setReplyDraft(session.id, itemId, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              closeReply(session.id);
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
          className="min-w-0 flex-1 resize-none bg-transparent text-small text-text outline-none placeholder:text-text3"
        />
        <Button primary disabled={!draft.trim() || submitting} onClick={send}>
          {t(submitting ? "async.sending" : "detail.send")}
        </Button>
      </div>
    </section>
  );
}

function AsyncQuestionCard({
  session,
  itemId,
  questions,
  working,
  canSteer,
  canQueue,
}: {
  session: Session;
  itemId: string;
  questions: readonly AsyncQuestionItem[];
  working: boolean;
  canSteer: boolean;
  canQueue: boolean;
}) {
  const t = useT();
  const k = asyncKey(session.id, itemId);
  const draft = useAsyncState((s) => s.questionDrafts[k]);
  const submitting = useAsyncState((s) => s.submitting[k] === true);
  const error = useAsyncState((s) => s.errors[k]);
  const updateQuestion = useAsyncState((s) => s.updateQuestion);
  const scope = useContext(Questions);

  const index = Math.min(draft?.index ?? 0, questions.length - 1);
  const folded = draft?.folded === true;
  const answers = draft?.answers ?? questions.map(() => EMPTY_ANSWER);
  const q = questions[index];
  const currentAnswer = answers[index] ?? EMPTY_ANSWER;

  if (!q) return null;

  const formatted = formatAsyncAnswer(questions, answers);
  const canSubmit = formatted !== "" && !submitting;
  const several = questions.length > 1;
  const isLast = index === questions.length - 1;

  const setFolded = (next: boolean) => updateQuestion(session.id, itemId, questions.length, (d) => ({ ...d, folded: next }));
  const later = () => (scope.enabled ? scope.close(itemId, "later") : setFolded(true));
  const setIndex = (next: number) => updateQuestion(session.id, itemId, questions.length, (d) => ({ ...d, index: next }));
  const toggleOption = (optIndex: number) =>
    updateQuestion(session.id, itemId, questions.length, (d) => ({
      ...d,
      answers: d.answers.map((a, i) => (i === index ? { ...a, selected: a.selected === optIndex ? null : optIndex } : a)),
    }));
  const setCustomText = (text: string) =>
    updateQuestion(session.id, itemId, questions.length, (d) => ({
      ...d,
      answers: d.answers.map((a, i) => (i === index ? { ...a, text } : a)),
    }));

  const submit = () => {
    if (!canSubmit) return;
    runDetached("async.answer", sendAsyncReply({ sessionId: session.id, itemId, text: formatted, canSteer, canQueue, working }));
  };

  if (folded) {
    return (
      <button
        type="button"
        data-async-question-folded=""
        onClick={() => setFolded(false)}
        className="flex min-h-hit w-full items-center gap-1 rounded-ask bg-surface px-2 py-tight text-left text-small text-text2 shadow-dock-pair outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={CircleHelp} className="shrink-0 text-text2" />
        <span className="min-w-0 flex-1 truncate font-medium text-text">{q.title}</span>
        {several && <span className="shrink-0 text-caption text-text3 tabular-nums">{t("card.position", { i: index + 1, n: questions.length })}</span>}
        <Icon icon={ChevronUp} className="size-icon-sm shrink-0 text-text3" />
      </button>
    );
  }

  return (
    <section aria-label={t("async.questionKind")} data-async-question="" className="flex shrink-0 flex-col gap-1 rounded-ask bg-surface px-2 pt-card-top pb-card-bottom shadow-dock-pair">
      <div className="flex h-act items-center gap-tight text-caption text-text2">
        <Icon icon={CircleHelp} className="size-icon-sm shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t("async.questionKind")}</span>
        {several && (
          <>
            <HeadButton icon={ChevronLeft} label={t("card.prev")} disabled={index === 0} onClick={() => setIndex(index - 1)} />
            <span className="text-caption text-text3 tabular-nums">{t("card.position", { i: index + 1, n: questions.length })}</span>
            <HeadButton icon={ChevronRight} label={t("card.next")} disabled={isLast} onClick={() => setIndex(index + 1)} />
          </>
        )}
        <HeadButton icon={X} label={t("detail.skip")} onClick={() => scope.close(itemId, "done")} />
        <HeadButton icon={ChevronDown} label={t("async.later")} onClick={later} />
      </div>
      <div className="text-small font-semibold text-text select-text">{q.title}</div>
      {q.options && q.options.length > 0 && (
        <div className="flex flex-col gap-tight">
          {keyedOptions(q.options).map(({ key, option, order }) => {
            const picked = currentAnswer.selected === order;
            return (
              <button
                key={key}
                type="button"
                disabled={submitting}
                aria-pressed={picked}
                data-async-choice={order}
                onClick={() => toggleOption(order)}
                className={`flex min-h-row w-full items-center gap-1 rounded-item px-1 py-tight text-left text-small outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${picked ? "bg-sel text-text" : "text-text hover:bg-fill"}`}
              >
                <span
                  className={`flex size-icon shrink-0 items-center justify-center rounded-item text-caption font-medium tabular-nums ${picked ? "bg-accent text-on-accent" : "bg-fill2 text-text2"}`}
                >
                  {order + 1}
                </span>
                <span className="min-w-0 flex-1">{option}</span>
                {picked && <Icon icon={Check} className="size-icon-sm shrink-0 text-text" />}
              </button>
            );
          })}
        </div>
      )}
      {error && (
        <div className="text-caption text-err" data-async-error={error === "unconfirmed" ? "unconfirmed" : "failed"}>
          <AnswerError session={session} error={error} />
        </div>
      )}
      <div className="flex items-center gap-1 pt-tight">
        <Icon icon={PenLine} className="size-icon-sm shrink-0 text-text3" />
        <textarea
          rows={1}
          disabled={submitting}
          value={currentAnswer.text}
          aria-label={t("card.writeOwn")}
          // design-lint: allow H13 (non-blocking async question custom input, states.md §4)
          placeholder={t("card.writeOwn")}
          onChange={(e) => setCustomText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setFolded(true);
            } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="min-w-0 flex-1 resize-none bg-transparent text-small text-text outline-none placeholder:text-text3"
        />
        <Button onClick={later}>{t("async.later")}</Button>
        {several && !isLast && !canSubmit && !submitting ? (
          <Button onClick={() => setIndex(index + 1)}>{t("detail.next")}</Button>
        ) : (
          <Button primary disabled={!canSubmit} onClick={submit}>
            {t(submitting ? "async.sending" : "async.answer")}
          </Button>
        )}
      </div>
    </section>
  );
}

function keyedOptions(options: readonly string[]): { key: string; option: string; order: number }[] {
  const seen = new Map<string, number>();
  return options.map((option, order) => {
    const count = (seen.get(option) ?? 0) + 1;
    seen.set(option, count);
    return { key: count === 1 ? option : `${option}#${count}`, option, order };
  });
}
