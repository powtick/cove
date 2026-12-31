import type { OpResult } from "@cove/backend/ops";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { Loading } from "../detail/Loading";
import { useT } from "../i18n";
import { ask, useReady } from "../plugins/api";
import { failureText } from "../plugins/text";
import type { Matter } from "../shared";
import { useStore } from "../store";
import { Button, TextArea } from "../ui/Form";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { Blocks, Card, CardSession, close, selection } from "./Card";
import { moveSample } from "./sample";
import { type Decision, updateDecision, useInbox } from "./store";

/** Reads the card, and again whenever its hub is back; what was read stays until then. */
function useApproval({ domain, request, kind }: Matter) {
  const ready = useReady(domain);
  const [read, setRead] = useState<{ readonly card?: OpResult<"plugin/approval">; readonly error?: unknown }>({});

  // biome-ignore lint/correctness/useExhaustiveDependencies: a hub that is back is asked again
  useEffect(() => {
    if (kind !== "pending") return;
    let open = true;
    runDetached(
      "inbox.approval",
      ask(domain, "plugin/approval", { approval: request }).then(
        (card) => {
          if (open) setRead({ card });
        },
        (error) => {
          if (open) setRead((before) => (before.card ? before : { error }));
        },
      ),
    );
    return () => {
      open = false;
    };
  }, [domain, request, kind, ready]);
  const unknown = read.error instanceof CoveError && read.error.name === "bad_response";
  return { ...read, unknown };
}

/** `covered`: the session opened from it is on top. */
export function PluginDecision({ entry, decision, covered }: { entry: Matter; decision: Decision; covered: boolean }) {
  const { id, request, domain, kind } = entry;
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  const { busy } = decision;
  const { card, error: unread, unknown } = useApproval(entry);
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
      entry={entry}
      covered={covered}
      body={body}
      plugin={card?.plugin}
      account={card?.account}
      title={card?.title ?? entry.preview ?? entry.title}
      footer={
        <>
          <CardSession entry={entry} device={card?.device} />
          <Presence className="error-in [--error-gap:var(--spacing)]">{failure && <InlineError message={busy ? t("inbox.decisionUnknown") : failure.message} detail={failure.detail} />}</Presence>
          {card || unknown ? (
            <Answer id={id} card={card} decision={decision} disabled={out || busy} invalid={invalid} decide={decide} leave={() => body.current?.focus({ preventScroll: true })} />
          ) : (
            // Kept while the card is read, so nothing moves up when the buttons come.
            kind === "pending" && <div className="h-field" />
          )}
        </>
      }
    >
      {unknown ? (
        t("inbox.updateCard")
      ) : card ? (
        <Blocks blocks={card.blocks} choices={decision.choices} locked={busy} pick={(key, value) => updateDecision(id, { choices: { ...decision.choices, [key]: value } })} />
      ) : (
        <Unread entry={entry} error={unread} />
      )}
    </Card>
  );
}

/** What stands for the card's blocks: a receipt's words, nothing while it is read (later its bars), or why it was not. */
function Unread({ entry, error }: { entry: Matter; error: unknown }) {
  const t = useT();
  if (entry.kind !== "pending") return entry.preview;
  return error === undefined ? <Loading label={t("sidebar.loading")} /> : <InlineError {...failureText(t, error, "inbox.readFailed")} />;
}

/** What to change, or deny and the action. Once a decision is on its way nothing in it changes any more. */
function Answer({
  id,
  card,
  decision,
  disabled,
  invalid,
  decide,
  leave,
}: {
  id: string;
  card: OpResult<"plugin/approval"> | undefined;
  decision: Decision;
  disabled: boolean;
  invalid: boolean;
  decide: (allow: boolean) => void;
  leave: () => void;
}) {
  const t = useT();
  const revises = decision.reason.trim() !== "";
  // As in every box: Return sends what is written, ⇧Return is a new line, Esc only leaves the box. It never approves.
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") leave();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (revises) decide(false);
  };
  return (
    <div className="flex flex-wrap items-end gap-1">
      <div className="min-w-0 flex-1">
        <TextArea
          grow
          rows={1}
          label={t("inbox.revision")}
          // design-lint: allow H13 (the inbox's revision box, states §4)
          placeholder={t("inbox.revision")}
          value={decision.reason}
          readOnly={decision.busy}
          onChange={(value) => updateDecision(id, { reason: value })}
          onKeyDown={keys}
        />
      </div>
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
    </div>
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
