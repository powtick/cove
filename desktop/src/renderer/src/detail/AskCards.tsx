import { ChevronLeft, ChevronRight, CircleHelp, FileText, Folder, Shield, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { QuestionReplyAnswer } from "../data/session-actions";
import { useT } from "../i18n";
import type { Session } from "../shared";
import { useStore } from "../store";
import type { Card, Scope } from "../transcript";
import { Icon } from "../ui/Icon";
import { MiddleText } from "../ui/MiddleText";
import { Button, type Done, HeadButton, Row, rowKeys, Shell, useFocusOnAppear, WriteRow } from "./CardParts";

// ---------------------------------------------------------------------------------------------
// Questions

interface Answer {
  picked: number[];
  /** What was written in the last row; it is the answer when there is one. */
  text: string;
  skipped: boolean;
}
const UNANSWERED: Answer = { picked: [], text: "", skipped: false };
const hasAnswer = (a: Answer) => a.picked.length > 0 || a.text.trim() !== "";

/** “Skip”: × on a lone question; on one of several, leaving it out where the agent takes that (`card.skip`). */
const skipOf = (card: Extract<Card, { kind: "question" }>, dismiss: () => void, leaveOut: () => void): (() => void) | undefined =>
  card.questions.length === 1 ? dismiss : card.skip === true ? leaveOut : undefined;

/**
 * One question at a time. A single choice picks and moves on (on the last question it submits; a
 * lone single-choice question answers on the click); a multiple choice ticks, then “Next”.
 * Writing in the last row makes that the answer. ‹ › page back to look at or change an answer; ×
 * answers none of them.
 */
export function QuestionCard({ card, done }: { card: Extract<Card, { kind: "question" }>; done: Done }) {
  const t = useT();
  const questions = card.questions;
  const direct = questions.length === 1 && !questions[0]?.multi && (questions[0]?.options.length ?? 0) > 0;
  const [index, setIndex] = useState(0);
  const [reached, setReached] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>(() => questions.map(() => UNANSWERED));
  const q = questions[index];
  const listRef = useFocusOnAppear<HTMLDivElement>(index, q && q.options.length > 0 ? "[data-choice]" : "input");
  if (!q) return null;
  const a = answers[index] ?? UNANSWERED;
  const update = (next: Answer) => setAnswers(answers.map((x, i) => (i === index ? next : x)));
  const last = index === questions.length - 1;
  const writable = q.free === true || q.options.length === 0;

  const buildAnswers = (all: Answer[]): QuestionReplyAnswer[] =>
    all.flatMap((ans, idx) => {
      const item = questions[idx];
      if (!item?.id || ans.skipped || !hasAnswer(ans)) return [];
      const trimmed = ans.text.trim();
      const optionIds = ans.picked.map((k) => item.options[k]?.id).filter((id): id is string => typeof id === "string");
      return [{ question: item.id, ...(optionIds.length > 0 ? { options: optionIds } : {}), ...(trimmed ? { text: trimmed } : {}) }];
    });
  const finish = (all: Answer[]) => {
    const answered = all.filter((x) => !x.skipped && hasAnswer(x)).length;
    const skipped = questions.length - answered;
    const what = answered === 0 ? t("detail.skippedAll") : skipped > 0 ? t("detail.answeredSkipped", { n: answered, k: skipped }) : t("detail.answeredMany", { n: answered });
    const abpAnswers = buildAnswers(all);
    done(answered === 0 ? "skip" : "answers", what, "running", undefined, {
      kind: "question",
      action: answered === 0 ? "decline" : "accept",
      ...(abpAnswers.length > 0 ? { answers: abpAnswers } : {}),
    });
  };
  const go = (to: number) => {
    setIndex(to);
    setReached(Math.max(reached, to));
  };
  const advance = (next: Answer) => {
    const all = answers.map((x, i) => (i === index ? next : x));
    if (last) finish(all);
    else {
      setAnswers(all);
      go(index + 1);
    }
  };
  const pick = (k: number) => {
    const option = q.options[k];
    if (!option) return;
    if (direct)
      done(`option_${k + 1}`, t("detail.answered", { choice: option.label }), "running", undefined, {
        kind: "question",
        action: "accept",
        answers: q.id && option.id ? [{ question: q.id, options: [option.id] }] : [],
      });
    else if (q.multi) update({ ...a, skipped: false, picked: a.picked.includes(k) ? a.picked.filter((x) => x !== k) : [...a.picked, k].sort() });
    else advance({ picked: [k], text: "", skipped: false });
  };
  const next = () => {
    if (!hasAnswer(a)) return;
    const text = a.text.trim();
    if (direct)
      done("other", t("detail.answered", { choice: text }), "running", undefined, {
        kind: "question",
        action: "accept",
        answers: q.id ? [{ question: q.id, text }] : [],
      });
    else advance({ ...a, skipped: false, picked: q.multi ? a.picked : text ? [] : a.picked });
  };
  const several = questions.length > 1;
  const dismiss = () => done("decline", t("card.notAnswered"), "running", undefined, { kind: "question", action: "decline" });
  const skip = skipOf(card, dismiss, () => advance({ ...UNANSWERED, skipped: true }));
  const end = (
    <>
      {several && (
        <>
          <HeadButton icon={ChevronLeft} label={t("card.prev")} disabled={index === 0} onClick={() => go(index - 1)} />
          <span className="text-caption text-text3 tabular-nums">{t("card.position", { i: index + 1, n: questions.length })}</span>
          <HeadButton icon={ChevronRight} label={t("card.next")} disabled={index >= reached} onClick={() => go(index + 1)} />
        </>
      )}
      <HeadButton icon={X} label={t("card.dismiss")} onClick={dismiss} />
    </>
  );

  return (
    <Shell icon={CircleHelp} kind={t("card.question")} end={end} label={q.question} onKeyDown={(e) => rowKeys(e, q.options.length, pick)}>
      <h3 className="m-0 pb-tight text-small font-semibold text-text select-text">{q.question}</h3>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is radio or checkbox (or their group), chosen at run time. */}
      <div ref={listRef} role={q.multi ? "group" : "radiogroup"} aria-label={q.question} className="flex flex-col">
        {q.options.map((o, k) => (
          <Row
            key={o.label}
            n={k + 1}
            label={o.label}
            desc={o.desc}
            recommended={o.recommended ?? false}
            role={q.multi ? "checkbox" : "radio"}
            checked={a.picked.includes(k)}
            onClick={() => pick(k)}
          />
        ))}
      </div>
      <WriteRow
        key={index}
        value={writable ? a.text : ""}
        onChange={(v) => update({ ...a, text: v })}
        onEnter={next}
        // design-lint: allow H13 (the owner's hint on the write-your-own row)
        placeholder={writable && q.options.length > 0 ? t("card.writeOwn") : undefined}
        label={q.secret ? t("detail.secret") : q.options.length > 0 ? t("detail.otherAnswer") : q.question}
        secret={q.secret === true}
        box={writable}
      >
        {skip && <Button onClick={skip}>{t("detail.skip")}</Button>}
        {(writable || !direct) && (
          <Button primary disabled={!hasAnswer(a)} onClick={next}>
            {last ? t("detail.submit") : t("detail.next")}
          </Button>
        )}
      </WriteRow>
    </Shell>
  );
}

// ---------------------------------------------------------------------------------------------
// Permission

/**
 * The command in full (wrapped, selectable), where it runs, then numbered rows: “Allow once” (focused),
 * each wider scope the agent offers, “Deny”. A scope written to the config is confirmed in place:
 * the rows become that scope with “Confirm”“Cancel” (focus on “Cancel”). Writing in the last row denies
 * with that note. Esc inside the card denies.
 */
export function PermissionCard({ session, card, done }: { session: Session; card: Extract<Card, { kind: "permission" }>; done: Done }) {
  const t = useT();
  const [persist, setPersist] = useState<Scope | null>(null);
  const [note, setNote] = useState("");
  const listRef = useFocusOnAppear<HTMLDivElement>(session.id, "[data-choice]");
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (persist) cancelRef.current?.focus();
  }, [persist]);
  const allowScope = (scope: Scope) =>
    done(scope.persists ? "allow_persist" : "allow_scope", t("detail.allowedScope", { scope: scope.label }), "running", undefined, {
      kind: "permission",
      ...(scope.id ? { optionId: scope.id } : {}),
      ...(scope.persists ? { persist: true } : {}),
    });
  const deny = () => done("deny", t("detail.denied"), "stopped", undefined, { kind: "permission", optionKind: "deny" });
  const tell = () => note.trim() && done("deny", t("card.deniedWith", { note: note.trim() }), "running", { message: note.trim() }, { kind: "permission", optionKind: "deny", reason: note.trim() });
  const rows = [
    { label: t("detail.allowOnce"), act: () => done("allow_once", t("detail.allowedOnce"), "running", undefined, { kind: "permission", optionKind: "allow_once" }) },
    ...(card.scopes ?? []).map((scope) => ({ label: scope.label, act: () => (scope.persists ? setPersist(scope) : allowScope(scope)) })),
    { label: t("detail.deny"), act: deny },
  ];
  return (
    <Shell
      icon={Shield}
      kind={t("card.permission")}
      label={t("detail.permissionTitle", { agent: t(`agent.${session.agent}`) })}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          if (persist) setPersist(null);
          else deny();
          return;
        }
        if (!persist) rowKeys(e, rows.length, (k) => rows[k]?.act());
      }}
    >
      <pre className="m-0 rounded-menu bg-side px-code-x py-1 font-mono text-code break-all whitespace-pre-wrap text-text select-text">{card.command}</pre>
      <span className="flex min-w-0 items-center gap-tight pb-tight text-caption text-text3">
        <Icon icon={Folder} className="size-icon-sm" />
        <MiddleText text={card.cwd} className="min-w-0 font-mono" />
      </span>
      {persist ? (
        <div className="flex items-center gap-button-gap">
          <span className="min-w-0 flex-1 truncate text-small text-text">{t("detail.persistScope", { scope: persist.label })}</span>
          <Button primary onClick={() => allowScope(persist)}>
            {t("detail.confirm")}
          </Button>
          <Button ref={cancelRef} onClick={() => setPersist(null)}>
            {t("detail.cancel")}
          </Button>
        </div>
      ) : (
        <>
          <div ref={listRef} className="flex flex-col">
            {rows.map((r, k) => (
              <Row key={r.label} n={k + 1} label={r.label} onClick={r.act} />
            ))}
          </div>
          {/* design-lint: allow H13 (the owner's hint on the write-your-own row) */}
          <WriteRow value={note} onChange={setNote} onEnter={tell} placeholder={t("card.tellInstead")} label={t("card.tellInstead")}>
            {note.trim() !== "" && (
              <Button primary onClick={tell}>
                {t("detail.send")}
              </Button>
            )}
          </WriteRow>
        </>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------------------------------------
// Plan

/**
 * A plan waiting for approval: “Read in full” on the first row (the full text is in the reader), its
 * title, the agent's own choices as numbered rows, and the last row is “Request changes”.
 */
export function PlanCard({ session, card, done }: { session: Session; card: Extract<Card, { kind: "plan" }>; done: Done }) {
  const t = useT();
  const openReader = useStore((s) => s.openReader);
  // Already open in the reader (the panel beside, or the reader page this card sits under): no “Read in full”.
  const reading = useStore((s) => s.reader?.id === session.id && s.reader.kind === "plan");
  const [note, setNote] = useState("");
  const listRef = useFocusOnAppear<HTMLDivElement>(session.id, "[data-choice]");
  const send = () => note.trim() && done("request_changes", t("detail.changesRequested"), "running", { message: note.trim() }, { kind: "plan", reason: note.trim() });
  const choose = (k: number) => {
    const o = card.options[k];
    if (o) done(o.id, t("detail.answered", { choice: o.label }), "running", undefined, { kind: "plan", optionId: o.id });
  };
  const end = !reading && (
    <button
      type="button"
      onClick={() => openReader({ kind: "plan", id: session.id })}
      className="shrink-0 rounded-item px-tight text-caption text-text2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring"
    >
      {t("detail.readAll")}
    </button>
  );
  return (
    <Shell icon={FileText} kind={t("card.plan")} end={end} label={card.title} onKeyDown={(e) => rowKeys(e, card.options.length, choose)}>
      <h3 className="m-0 min-w-0 truncate pb-tight text-small font-semibold text-text">{card.title}</h3>
      <div ref={listRef} className="flex flex-col">
        {card.options.map((o, k) => (
          <Row key={o.id} n={k + 1} label={o.label} onClick={() => choose(k)} />
        ))}
      </div>
      {/* design-lint: allow H13 (the owner's hint on the write-your-own row) */}
      <WriteRow value={note} onChange={setNote} onEnter={send} placeholder={t("detail.requestChanges")} label={t("detail.requestChanges")}>
        {note.trim() !== "" && (
          <Button primary onClick={send}>
            {t("detail.sendNote")}
          </Button>
        )}
      </WriteRow>
    </Shell>
  );
}
