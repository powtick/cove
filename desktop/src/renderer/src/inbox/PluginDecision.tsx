import type { OpResult } from "@cove/backend/ops";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { runDetached } from "../../../shared/detached";
import { CoveError } from "../data/link";
import { live } from "../data/live";
import { useT } from "../i18n";
import { ask } from "../plugins/api";
import { failureText } from "../plugins/text";
import { besideRoom } from "../room";
import { type Matter, matterSession, SIZE, sessionTitle } from "../shared";
import { useStore } from "../store";
import { Button, TextArea } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { moveSample } from "./sample";
import { type Decision, openDecision, updateDecision, useInbox } from "./store";

function close(id: string) {
  if (useInbox.getState().approval?.id === id) openDecision(undefined);
}

/** This drawer targets the hub request, even when the session has closed. The body is always plain text. */
export function PluginDecision({ entry, decision }: { entry: Matter; decision: Decision }) {
  const { id, request, domain, kind } = entry;
  const t = useT();
  const width = useStore((s) => besideRoom(s).width);
  const over = useStore((s) => besideRoom(s).over);
  const max = useStore((s) => besideRoom(s).max);
  const session = useStore((s) => matterSession(s.snap, entry));
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  const [card, setCard] = useState<OpResult<"plugin/approval">>();
  const { reason, busy } = decision;
  const [readError, setError] = useState<unknown>();
  const error = readError ?? decision.error;
  const { setBesideWidth } = useStore.getState();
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
    function back(e: KeyboardEvent) {
      if (e.isComposing || !(e.key === "Escape" || (e.metaKey && e.key === "["))) return;
      e.preventDefault();
      e.stopPropagation();
      close(id);
    }
    window.addEventListener("keydown", back, true);
    return () => {
      open = false;
      window.removeEventListener("keydown", back, true);
    };
  }, [id, kind, request, domain]);
  const decide = (allow: boolean) => {
    if (useInbox.getState().approval?.busy || !card || out) return;
    updateDecision(id, { busy: true, error: undefined });
    runDetached(
      "inbox.answer",
      ask(domain, "plugin/answer", { approval: request, allow, ...(!allow && reason && { reason }) }).then(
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
    <aside data-approval={request} data-over={over ? "" : undefined} className="beside flex-col" style={{ width }} aria-label={entry.title}>
      <div className="flex min-h-button items-center gap-1 px-2 pt-2">
        <span className="min-w-0 flex-1 text-base font-medium wrap-anywhere">{session ? sessionTitle(session, t) : entry.title}</span>
        <IconButton icon={X} label={t("detail.closeBeside")} onClick={() => close(id)} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 text-chat wrap-anywhere select-text">
        {card ? (
          <>
            <div className="text-small text-text2">{[card.plugin, card.account].filter(Boolean).join(" · ")}</div>
            <h2 className="my-2 text-h2 font-semibold whitespace-pre-wrap">{card.title}</h2>
            <div className="whitespace-pre-wrap">{card.body}</div>
          </>
        ) : kind !== "pending" ? (
          <div className="whitespace-pre-wrap">{entry.preview}</div>
        ) : (
          !error && t("sidebar.loading")
        )}
      </div>
      {error !== undefined && (
        <div role="alert" className="px-2 text-base text-err">
          {busy ? t("inbox.decisionUnknown") : failureText(t, error, "detail.answerRejected").message}
        </div>
      )}
      {card && (
        <div className="flex flex-col gap-1 p-2">
          <div className="text-small text-text2">
            {t("inbox.declineNote")}
            <TextArea label={t("inbox.declineNote")} value={reason} rows={2} onChange={(value) => updateDecision(id, { reason: value })} />
          </div>
          <div className="flex justify-end gap-1">
            <Button disabled={busy || out} onClick={() => decide(false)}>
              {t("detail.deny")}
            </Button>
            <Button tone="primary" disabled={busy || out || !!reason} onClick={() => decide(true)}>
              {t("inbox.allowTool")}
            </Button>
          </div>
        </div>
      )}
      {!over && (
        <ResizeHandle
          label={t("detail.resizeBeside")}
          side="left"
          width={width}
          min={SIZE["content-drag-min"]}
          max={max}
          reset={width}
          onWidth={(next) => setBesideWidth(Math.min(max, Math.max(SIZE["content-drag-min"], next)))}
          onReset={() => setBesideWidth(null)}
        />
      )}
    </aside>
  );
}
