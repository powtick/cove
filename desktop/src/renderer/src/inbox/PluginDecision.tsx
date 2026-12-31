import type { OpResult } from "@cove/backend/ops";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { useT } from "../i18n";
import { ask } from "../plugins/api";
import { failureText } from "../plugins/text";
import type { Matter } from "../shared";
import { useStore } from "../store";
import { Button, TextArea } from "../ui/Form";
import { Blocks, Card, CardSession, close, selection } from "./Card";
import { moveSample } from "./sample";
import { type Decision, updateDecision, useInbox } from "./store";

function useApproval({ domain, request, kind }: Matter) {
  const [card, setCard] = useState<OpResult<"plugin/approval">>();
  const [readError, setError] = useState<unknown>();

  useEffect(() => {
    let open = true;
    if (kind === "pending") {
      runDetached(
        "inbox.approval",
        ask(domain, "plugin/approval", { approval: request }).then(
          (value) => {
            if (open) setCard(value);
          },
          (e) => {
            if (open) setError(e);
          },
        ),
      );
    }

    return () => {
      open = false;
    };
  }, [domain, request, kind]);
  const unknown = readError instanceof CoveError && readError.name === "bad_response";
  return { card, readError, unknown };
}

/** `covered`: the session opened from it is on top. */
export function PluginDecision({ entry, decision, covered }: { entry: Matter; decision: Decision; covered: boolean }) {
  const { id, request, domain, kind } = entry;
  const t = useT();
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  const body = useRef<HTMLDivElement>(null);
  const { busy } = decision;
  const reason = decision.reason.trim();
  const { card, readError, unknown } = useApproval(entry);
  const error = readError ?? decision.error;
  const disabled = out || busy;
  const { choices, invalid } = selectedOptions(card, decision);
  const decide = (allow: boolean) => {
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

  // As in every box: Return sends what is written, ⇧Return is a new line, Esc only leaves the box. It never approves.
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") body.current?.focus({ preventScroll: true });
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (reason) decide(false);
  };

  return (
    <Card
      entry={entry}
      covered={covered}
      body={body}
      plugin={card?.plugin}
      account={card?.account}
      title={card?.title ?? entry.preview ?? entry.title}
      footer={
        <>
          <CardSession entry={entry} device={card?.device} />
          {error !== undefined && !unknown && (
            <div role="alert" className="text-base text-err">
              {busy ? t("inbox.decisionUnknown") : failureText(t, error, "detail.answerRejected").message}
            </div>
          )}
          {(card || unknown) && (
            <div className="flex flex-wrap items-end gap-1">
              <div className="min-w-0 flex-1">
                <TextArea
                  grow
                  rows={1}
                  label={t("inbox.revision")}
                  // design-lint: allow H13 (the inbox's revision box, states §4)
                  placeholder={t("inbox.revision")}
                  value={decision.reason}
                  onChange={(value) => updateDecision(id, { reason: value })}
                  onKeyDown={keys}
                />
              </div>
              {reason ? (
                <Button tone="primary" disabled={disabled} onClick={() => decide(false)}>
                  {t("inbox.returnEdit")}
                </Button>
              ) : (
                <>
                  <Button disabled={disabled} onClick={() => decide(false)}>
                    {t("detail.deny")}
                  </Button>
                  {card && (
                    <Button tone={card.danger ? "danger" : "primary"} disabled={disabled || !!invalid} onClick={() => decide(true)}>
                      {card.verb ?? t("inbox.approveTool")}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      }
    >
      {unknown ? (
        t("inbox.updateCard")
      ) : card ? (
        <Blocks blocks={card.blocks} choices={decision.choices} pick={(key, value) => updateDecision(id, { choices: { ...decision.choices, [key]: value } })} />
      ) : kind !== "pending" ? (
        entry.preview
      ) : (
        !error && t("sidebar.loading")
      )}
    </Card>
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
  const invalid = card?.blocks.some((b) => b.kind === "choice" && selection(b, decision.choices).length < (b.minimum ?? (b.multi ? 0 : 1)));
  return { choices, invalid };
}
