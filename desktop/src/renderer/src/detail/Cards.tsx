import { useState } from "react";
import { runDetached } from "../../../shared/detached";
import { respond, useSample } from "../background/sample";
import { respondInteractionOnHub } from "../data/actions";
import { interactionSendKey, useAnswers } from "../data/interaction-send";
import { live } from "../data/live";
import { operationError } from "../data/messages";
import type { InteractionReply } from "../data/session-actions";
import type { Timeline } from "../data/timeline";
import { unscoped } from "../data/view";
import { useT } from "../i18n";
import { clockTime, type Session } from "../shared";
import { readerOf } from "../state";
import { useStore } from "../store";
import type { Card } from "../transcript";
import { PermissionCard, PlanCard, QuestionCard } from "./AskCards";
import type { Done } from "./CardParts";
import { DialogCard, TerminalCard } from "./DialogCard";
import { FormCard } from "./FormCard";

/*
 * What the agent waits on (components §8, §9): its own box above the input box, all five kinds in
 * one shell. The first row names the kind (icon and word, small, text2) with its controls at the
 * end; then the question, command or title; then numbered rows; then a row to write your own. No
 * amber anywhere on a card: amber is the status dot's. Answering leaves a receipt and the card goes.
 */

export function PendingCard({ session, card, interaction }: { session: Session; card: Card; interaction?: Timeline["card"] }) {
  const t = useT();
  const work = useSample(session.id);
  const answer = useStore((s) => s.answer);
  const closeReader = useStore((s) => s.closeReader);
  const zone = useStore((s) => s.snap.time_zone);
  const now = useStore((s) => s.snap.now);
  const [failure, setFailure] = useState<{ key: string; code: string }>();
  const key = interaction ? interactionSendKey(session.id, interaction) : "";
  const current = useAnswers((s) => s.get(session.id));
  const answerForCard = current?.key === key ? current : undefined;
  const sending = !!answerForCard && !answerForCard.failure;
  const submit = (reply: InteractionReply) => {
    if (!interaction) return;
    if (sending || interaction.state === "resolving") return;
    setFailure(undefined);
    runDetached(
      "interaction.respond",
      respondInteractionOnHub(session.id, interaction, reply, (code) => setFailure({ key, code })).then((ok) => {
        if (ok && readerOf(useStore.getState(), session.id)?.kind === "plan") closeReader(session.id);
      }),
    );
  };
  const done: Done = (choice, what, next = "running", values, reply) => {
    if (work && reply) return respond(work, reply);
    if (live && interaction && reply && unscoped(session.id)) return submit(reply);
    answer(session.id, choice, t("detail.receipt", { choice: what, device: t("detail.thisDevice"), time: clockTime(now, zone) }), next, values);
  };
  if (card.kind === "terminal") return <TerminalCard session={session.id} card={card} />;
  const body =
    card.kind === "dialog" ? (
      <DialogCard key={key} card={card} done={done} error={failure?.key === key ? failure.code : undefined} />
    ) : card.kind === "permission" ? (
      <PermissionCard session={session} card={card} done={done} />
    ) : card.kind === "question" ? (
      <QuestionCard card={card} done={done} />
    ) : card.kind === "form" ? (
      <FormCard session={session} card={card} done={done} />
    ) : (
      <PlanCard session={session} card={card} done={done} />
    );
  const refusal = answerForCard?.failure;
  const code = work?.response?.error ?? refusal?.code;
  const retry = () => {
    if (work) respond(work);
    else if (refusal) submit(refusal.reply);
  };
  const busy = sending || interaction?.state === "resolving" || work?.isSubmitting === true;
  return (
    <>
      <fieldset className="contents" disabled={busy} aria-busy={busy}>
        {body}
      </fieldset>
      {code && (
        <div data-answer-error="" role="alert" className="flex items-center gap-1 px-2 text-small text-text">
          <span className="flex-1">{operationError(t, code)}</span>
          <button type="button" data-answer-retry="" className="rounded-item px-1 hover:bg-fill" disabled={busy} onClick={retry}>
            {t("conn.retry")}
          </button>
        </div>
      )}
    </>
  );
}
