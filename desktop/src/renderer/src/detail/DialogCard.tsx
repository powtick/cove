import { CircleAlert, CircleHelp, ClipboardList, FileText, MessageSquareWarning, Shield } from "lucide-react";
import { useState } from "react";
import type { Card } from "../conversation";
import { useT } from "../i18n";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { Button, type Done, Row, rowKeys, Shell, useFocusOnAppear } from "./CardParts";

type Dialog = Extract<Card, { kind: "dialog" }>;
type Choice = Dialog["options"][number];

/** The terminal's own options, in screen order. A persistent choice always needs a separate confirmation. */
export function DialogCard({ card, done, error }: { card: Dialog; done: Done; error: string | undefined }) {
  const t = useT();
  const [confirm, setConfirm] = useState<Choice>();
  const [sent, setSent] = useState<Choice>();
  const selected = Math.max(
    0,
    card.options.findIndex((o) => o.id === card.selected),
  );
  const rows = useFocusOnAppear<HTMLDivElement>(confirm, `[data-choice]:nth-child(${selected + 1})`);
  const cancel = useFocusOnAppear<HTMLButtonElement>(confirm);
  const send = (option: Choice) => {
    setSent(option);
    setConfirm(undefined);
    done(option.id, t("detail.answered", { choice: option.label }), "running", undefined, { kind: "dialog", optionId: option.id, persist: option.persists });
  };
  const choose = (option: Choice) => (option.persists ? setConfirm(option) : send(option));
  return (
    <Shell
      icon={MessageSquareWarning}
      kind={t("detail.confirm")}
      label={card.title}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.closest("[data-pane]")?.querySelector<HTMLElement>('[data-scroll="conversation"]')?.focus({ preventScroll: true });
          return;
        }
        if (!confirm)
          rowKeys(e, card.options.length, (i) => {
            const o = card.options[i];
            if (o) choose(o);
          });
      }}
    >
      <DialogText card={card} />
      {confirm ? (
        <div className="flex items-center gap-button-gap">
          <span className="min-w-0 flex-1 text-small wrap-anywhere text-text">{t("detail.persistScope", { scope: confirm.label })}</span>
          <Button primary onClick={() => send(confirm)}>
            {t("detail.confirm")}
          </Button>
          <Button ref={cancel} onClick={() => setConfirm(undefined)}>
            {t("detail.cancel")}
          </Button>
        </div>
      ) : (
        <div ref={rows} className="flex flex-col">
          {card.options.map((o, i) => (
            <Row key={o.id} n={i + 1} label={o.label} onClick={() => choose(o)} />
          ))}
        </div>
      )}
      <Presence className="error-in [--error-gap:var(--spacing)]">
        {!confirm && error && sent && (
          <div role="alert" className="flex items-center gap-1 text-small text-text2">
            <Icon icon={CircleAlert} className="size-icon-sm text-err" />
            {t(error === "dialog_gone" ? "card.dialogGone" : "errors.cardUnconfirmed")}
            <Button onClick={() => choose(sent)}>{t("conn.retry")}</Button>
          </div>
        )}
      </Presence>
    </Shell>
  );
}

function DialogText({ card }: { card: Pick<Dialog, "title" | "prompt"> }) {
  return (
    <>
      <div className="text-small font-semibold wrap-anywhere text-text select-text">{card.title}</div>
      {card.prompt && <div className="text-small wrap-anywhere whitespace-pre-wrap text-text2 select-text">{card.prompt}</div>}
    </>
  );
}

const icons = { dialog: MessageSquareWarning, permission: Shield, question: CircleHelp, plan: FileText, form: ClipboardList };

/** No client answer route. Show the question and the existing terminal switch, without any answer controls. */
export function TerminalCard({ session, card }: { session: string; card: Extract<Card, { kind: "terminal" }> }) {
  const t = useT();
  const setFace = useStore((s) => s.setFace);
  const heading = card.subject === "dialog" ? t("detail.confirm") : t(`card.${card.subject}`);
  return (
    <Shell icon={icons[card.subject]} kind={heading} label={card.title}>
      <DialogText card={card} />
      <div className="flex items-center gap-button-gap">
        <span className="min-w-0 flex-1 text-small text-text2">{t("card.answerInTerminal")}</span>
        <Button onClick={() => setFace(session, "terminal")}>{t("detail.openTerminal")}</Button>
      </div>
    </Shell>
  );
}
