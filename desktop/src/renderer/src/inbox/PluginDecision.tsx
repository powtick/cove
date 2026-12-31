import type { OpResult } from "@cove/backend/ops";
import { useLayoutEffect, useRef } from "react";
import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { AttachmentPage } from "../files/AttachmentPage";
import { useT } from "../i18n";
import { ask } from "../plugins/api";
import { failureText } from "../plugins/text";
import type { Matter } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Blocks, selection } from "./Blocks";
import { Card, CardBox, CardFailure, CardRoom, CardSession, Unread, useCardRead } from "./Card";
import { moveSample } from "./sample";
import { backFromFile, type Decision, openDecision, updateDecision, useInbox } from "./store";

function close(id: string) {
  if (useInbox.getState().approval === id) openDecision(undefined);
}

/** `covered`: the session opened from it is on top. */
export function PluginDecision({ entry, decision, covered }: { entry: Matter; decision: Decision; covered: boolean }) {
  const { id, request, domain, kind } = entry;
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  const { busy, file } = decision;
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (file) body.current?.closest("aside")?.querySelector<HTMLElement>("[data-attachment-page] button")?.focus({ preventScroll: true });
    else if (pressed.current) {
      pressed.current.focus({ preventScroll: true });
      pressed.current = null;
    }
  }, [file]);
  const { card, error: unread, again } = useCardRead(domain, request + kind, kind === "pending" ? () => ask(domain, "plugin/approval", { approval: request }) : null);
  // Only a newer App can show all of what it asks.
  const unknown = unread instanceof CoveError && unread.name === "bad_response";
  const { choices, invalid } = selectedOptions(card, decision);
  const failure = decision.error === undefined ? null : failureText(t, decision.error, "detail.answerRejected");
  const decide = (allow: boolean) => {
    const reason = decision.reason.trim();
    if (useInbox.getState().decisions[id]?.busy || out) return;
    if (allow && (!card || invalid || reason)) return;
    // Its buttons lock: the keyboard must not fall off the page with them.
    body.current?.focus({ preventScroll: true });
    updateDecision(id, { busy: true, error: undefined });
    runDetached(
      "inbox.answer",
      ask(domain, "plugin/answer", { approval: request, allow, ...(allow && Object.keys(choices).length > 0 && { choices }), ...(!allow && reason && { reason }) }).then(
        () => {
          if (!live) moveSample(entry, "done");
          close(id);
        },
        (e) => {
          const uncertain = e instanceof CoveError && ["timed_out", "timeout", "connection_lost", "bad_response"].includes(e.name);
          updateDecision(id, { busy: uncertain, error: e });
        },
      ),
    );
  };

  return (
    <Card
      kind="approval"
      id={request}
      domain={domain}
      icon={entry.pluginIcon}
      plugin={card?.plugin ?? entry.pluginName}
      account={card?.account}
      title={card?.title ?? entry.preview ?? entry.title}
      covered={covered}
      preview={file && <AttachmentPage docked={false} file={file} onClose={backFromFile} />}
      body={body}
      onClose={() => close(id)}
      footer={
        <>
          <CardSession id={entry.session} title={entry.title} device={card?.device ?? entry.device} open={useStore.getState().openBeside} leave={() => close(id)} />
          <CardFailure failure={failure && (busy ? { ...failure, message: t("inbox.decisionUnknown") } : failure)} />
          {card || unknown ? (
            <Answer id={id} card={card} decision={decision} disabled={out || busy} invalid={invalid} decide={decide} leave={() => body.current?.focus({ preventScroll: true })} />
          ) : (
            kind === "pending" && <CardRoom />
          )}
        </>
      }
    >
      {unknown ? (
        t("inbox.updateCard")
      ) : card ? (
        <Blocks
          blocks={card.blocks}
          openFile={(input) => {
            pressed.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            updateDecision(id, { file: { ...input, hubId: domain, ...(!live && input.ref === "tool-demo" && { previewText: "Review the billing export on Friday." }) } });
          }}
          choices={decision.choices}
          locked={busy}
          pick={(key, value) => updateDecision(id, { choices: { ...decision.choices, [key]: value } })}
        />
      ) : kind === "pending" ? (
        <Unread error={unread} again={again} />
      ) : (
        entry.preview
      )}
    </Card>
  );
}

interface AnswerProps {
  id: string;
  card: OpResult<"plugin/approval"> | undefined;
  decision: Decision;
  disabled: boolean;
  invalid: boolean;
  decide: (allow: boolean) => void;
  leave: () => void;
}

/** What to change, or deny and the action. */
function Answer({ id, card, decision, disabled, invalid, decide, leave }: AnswerProps) {
  const t = useT();
  const revises = decision.reason.trim() !== "";
  return (
    <CardBox
      label={t("inbox.revision")}
      value={decision.reason}
      locked={decision.busy}
      onChange={(reason) => updateDecision(id, { reason })}
      // It never approves.
      onReturn={() => revises && decide(false)}
      leave={leave}
    >
      {revises ? (
        <Button tone="primary" disabled={disabled} onClick={() => decide(false)}>
          {t("inbox.returnEdit")}
        </Button>
      ) : (
        <>
          <Button disabled={disabled} onClick={() => decide(false)}>
            {t("detail.deny")}
          </Button>
          {card && (
            <Button tone={card.danger ? "danger" : "primary"} disabled={disabled || invalid} onClick={() => decide(true)}>
              {card.verb ?? t("inbox.approveTool")}
            </Button>
          )}
        </>
      )}
    </CardBox>
  );
}

function selectedOptions(card: OpResult<"plugin/approval"> | undefined, decision: Decision) {
  const choices = Object.fromEntries(
    (card?.blocks ?? [])
      .filter((b) => b.kind === "choice")
      .map((b) => {
        const picked = selection(b, decision.choices);
        return [b.id, b.multi ? picked : (picked[0] ?? "")];
      }),
  );
  const invalid = (card?.blocks ?? []).some((b) => b.kind === "choice" && selection(b, decision.choices).length < (b.minimum ?? (b.multi ? 0 : 1)));
  return { choices, invalid };
}
