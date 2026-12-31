import { MessagesSquare, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, type RefObject, useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { TitleBar } from "../detail/Detail";
import { Loading } from "../detail/Loading";
import { useT } from "../i18n";
import { Logo } from "../marks/AgentMark";
import { useReady } from "../plugins/api";
import { PluginIcon } from "../plugins/Parts";
import { failureText } from "../plugins/text";
import { besideRoom } from "../room";
import { SIZE, sessionTitle, topicOfSession } from "../shared";
import { useStore } from "../store";
import { TextArea } from "../ui/Form";
import { IconButton } from "../ui/IconButton";
import { InlineError } from "../ui/InlineError";
import { Presence } from "../ui/Presence";
import { ResizeHandle } from "../ui/ResizeHandle";

// The parts of a plugin's card in the drawer (inbox §3, §4): a request and an event are read, told and answered alike.

/** Reads what a card shows, and again once its hub is back or when asked to when it could not be read; what was read stays as it is. */
export function useCardRead<T>(domain: string, key: string, read: (() => Promise<T>) | null) {
  const ready = useReady(domain);
  const [result, setResult] = useState<{ readonly card?: T; readonly error?: unknown }>({});
  const [turn, setTurn] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for what is read, and a hub that is back is asked again
  useEffect(() => {
    if (!read || result.card) return;
    let open = true;
    const show = (next: typeof result) => {
      if (open) setResult(next);
    };
    runDetached(
      "inbox.card",
      read().then(
        (card) => show({ card }),
        (error) => show({ error }),
      ),
    );
    return () => {
      open = false;
    };
  }, [domain, key, ready, turn]);
  const again = () => {
    setResult({});
    setTurn(turn + 1);
  };
  return { ...result, again: ready ? again : undefined };
}

/** What stands for what is not read yet: nothing at first, later its bars, or why it was not. `again`: while its hub can be asked. */
export function Unread({ error, again }: { error: unknown; again: (() => void) | undefined }) {
  const t = useT();
  if (error === undefined) return <Loading label={t("sidebar.loading")} />;
  return (
    <InlineError {...failureText(t, error, "inbox.readFailed")}>
      {again && (
        <button
          type="button"
          className="shrink-0 rounded-item hover:underline"
          onClick={(e) => {
            // It goes with the reason: the keyboard goes to the row this unfolded from, or to the start of the card.
            const { currentTarget: at } = e;
            (at.closest("section, li")?.querySelector<HTMLElement>("[aria-expanded]") ?? at.closest<HTMLElement>("[data-card-body]"))?.focus({ preventScroll: true });
            again();
          }}
        >
          {t("conn.retry")}
        </button>
      )}
    </InlineError>
  );
}

/** The session a card is about: its name opens it there, the button after it leads to its page and leaves the card. */
export function CardSession({ id, title: known, device, open, leave }: { id: string | undefined; title: string; device: string | undefined; open: (id: string) => void; leave: () => void }) {
  const t = useT();
  const session = useStore((s) => s.snap.sessions.find((one) => one.id === id) ?? s.snap.archived.find((one) => one.id === id));
  const topic = useStore((s) => (session ? topicOfSession(s.snap, session.id) : undefined));
  const { openSession, openTopic } = useStore.getState();
  const title = [session ? sessionTitle(session, t) : id ? known : null, device].filter(Boolean).join(" · ");
  if (!title) return null;
  return (
    <div className="flex min-w-0 items-center gap-1 text-small text-text2">
      {session ? (
        <>
          <button type="button" className="flex min-w-0 items-center gap-1 rounded-item hover:text-text" aria-label={t("inbox.readSession")} title={title} onClick={() => open(session.id)}>
            <span className="size-icon shrink-0">
              <Logo agent={session.agent} />
            </span>
            <span className="truncate">{title}</span>
          </button>
          <IconButton
            icon={MessagesSquare}
            label={t("detail.toSessions")}
            onClick={() => {
              leave();
              if (topic) openTopic(topic.id, session.id);
              else openSession(session.id, "chat");
            }}
          />
        </>
      ) : (
        title
      )}
    </div>
  );
}

/** Why the last press came to nothing, over the buttons. */
export function CardFailure({ failure }: { failure: { readonly message: string; readonly detail: string } | null }) {
  return <Presence className="error-in [--error-gap:var(--spacing)]">{failure && <InlineError {...failure} />}</Presence>;
}

/** The buttons' room while the card is read, so nothing moves up when they come. */
export const CardRoom = () => <div className="h-field" />;

/** The box of a card, with the buttons after it. As in every box Return sends what is written, ⇧Return is a new line, and Esc only leaves it. */
export function CardBox({
  box,
  label,
  value,
  locked,
  onChange,
  onClick,
  onReturn,
  leave,
  children,
}: {
  box?: Ref<HTMLDivElement>;
  label: string;
  value: string;
  /** What was written is on its way. */
  locked: boolean;
  onChange: (value: string) => void;
  onClick?: () => void;
  onReturn: () => void;
  leave: () => void;
  children: ReactNode;
}) {
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") leave();
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    onReturn();
  };
  return (
    <div className="flex flex-wrap items-end gap-1">
      <div ref={box} className="min-w-0 flex-1">
        <TextArea
          grow
          rows={1}
          label={label}
          // design-lint: allow H13 (the box of a card in the inbox, states §4)
          placeholder={label}
          value={value}
          readOnly={locked}
          onChange={onChange}
          onKeyDown={keys}
          onClick={onClick}
        />
      </div>
      {children}
    </div>
  );
}

/** The card's frame: whose it is in the drawer's title bar, what it says, and its action area at the bottom. */
export function Card({
  kind,
  id,
  domain,
  icon,
  plugin,
  account,
  title,
  covered,
  above = false,
  preview,
  body,
  onClose,
  children,
  footer,
}: {
  kind: "approval" | "event";
  id: string;
  domain: string;
  icon: string | undefined;
  plugin: string | undefined;
  account: string | undefined;
  title: string;
  /** The session opened from it is on top. */
  covered: boolean;
  /** It was opened from the session in the drawer and lies over that one. */
  above?: boolean;
  preview?: ReactNode;
  body: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const t = useT();
  const width = useStore((s) => besideRoom(s).width);
  const max = useStore((s) => besideRoom(s).max);
  const over = useStore((s) => besideRoom(s).over) || above;
  const { setBesideWidth } = useStore.getState();
  const whose = [plugin, account].filter(Boolean).join(" · ");
  return (
    <aside
      hidden={covered}
      data-approval={kind === "approval" ? id : undefined}
      data-event-card={kind === "event" ? id : undefined}
      data-over={over ? "" : undefined}
      className="beside flex-col"
      style={{ width }}
      aria-label={title}
    >
      {preview}
      <div className={preview ? "hidden" : "contents"}>
        <TitleBar aside end={<IconButton icon={X} label={t("detail.closeBeside")} onClick={onClose} />}>
          <PluginIcon domain={domain} icon={icon} />
          <span className="min-w-0 flex-1 truncate text-small" title={whose}>
            {whose}
          </span>
        </TitleBar>
        <div ref={body} tabIndex={-1} data-card-body="" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2 text-base wrap-anywhere outline-none select-text">
          <h2 className="text-h2 font-semibold">{title}</h2>
          {children}
        </div>
        <div className="flex shrink-0 flex-col gap-1 border-t border-hair p-2">{footer}</div>
      </div>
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
