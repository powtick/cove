import { ChevronLeft, Clock, CornerDownRight, LockKeyhole, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Card, Turn } from "../conversation";
import { isRetryableReason } from "../data/messages";
import { readOlder, useSessionFeed } from "../data/page";
import type { Timeline } from "../data/timeline";
import { PendingCard } from "../detail/Cards";
import { ComposerBox } from "../detail/ComposerBox";
import { SendButton } from "../detail/ComposerParts";
import { agentDraftKey } from "../detail/drafts";
import { ErrorCard } from "../detail/ErrorCard";
import { FoldedSteps, StepList } from "../detail/ProcessBlocks";
import { FirstMessage } from "../detail/YourMessage";
import { useT } from "../i18n";
import { Markdown } from "../md/Markdown";
import { LightsSpacer } from "../nav/lights";
import { clockTime, type Session } from "../shared";
import { useStore } from "../store";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { PanelEdge, usePanelWidth } from "../ui/PanelEdge";
import { message } from "./actions";
import { Glyph, StopButton, Value, WorkError } from "./Item";
import { type Entry, showAgent, type Work } from "./sample";
import { thread } from "./transcript";
import { useTail } from "./useTail";

/** Older turns can hold this agent's launch. Both columns page the same subscription. */
function Earlier({ session }: { session: Session }) {
  const t = useT();
  const { older, snapshot } = useSessionFeed(session);
  if (!snapshot?.has_more_before || !snapshot.before) return null;
  return (
    <div className="flex items-center justify-center gap-1 text-small text-text2">
      {older === "failed" && <span role="status">{t("detail.historyFailed")}</span>}
      <button data-agent-older="" type="button" disabled={older === true} onClick={() => readOlder(session.id)} className="rounded-item px-1 py-tight hover:bg-fill">
        {t(older === "failed" ? "conn.retry" : older ? "sidebar.loading" : "sidebar.loadMore")}
      </button>
    </div>
  );
}

function Assignment({ turn, session }: { turn: Turn; session: Session }) {
  const zone = useStore((s) => s.snap.time_zone);
  const closeReader = useStore((s) => s.closeReader);
  return (
    <div data-letter="" data-prompt="" className="flex flex-col gap-tight">
      <div className="flex items-center gap-tight text-caption text-text3">
        <Icon icon={CornerDownRight} className="size-icon-sm" />
        <button type="button" data-agent-letter="" className="min-w-0 truncate text-text2 hover:text-text focus-visible:underline" onClick={() => closeReader(session.id)}>
          {session.title}
        </button>
        <time className="shrink-0">{clockTime(turn.from.at, zone)}</time>
      </div>
      <div className="ml-1 border-l border-hair pl-2 text-chat wrap-anywhere whitespace-pre-wrap text-prose select-text">{turn.text}</div>
    </div>
  );
}

function Messages({ work, agent }: { work: Work; agent: Entry }) {
  const t = useT();
  return [...work.messages].map(([key, m]) => {
    if (m.agent !== agent.id || m.queued) return null;
    const retry = m.retryable ?? (m.error && isRetryableReason(m.error));
    return (
      <div key={key} className="flex flex-col items-end gap-tight">
        <FirstMessage turn={{ text: m.text, from: { kind: "you", at: m.at ?? work.sample?.now ?? work.state.since, device: "" } }} />
        {m.error && (
          <WorkError code={m.error} fallback="errors.cannotSend">
            {retry && (
              <button
                type="button"
                disabled={!work.composer(agent) || work.composer(agent) === "reject"}
                className="shrink-0 rounded-item font-medium text-text hover:underline"
                onClick={() => message(work, agent.id, m.text, key)}
              >
                {t("detail.resend")}
              </button>
            )}
          </WorkError>
        )}
      </div>
    );
  });
}

function AgentBox({ work, agent, draft, blocked }: { work: Work; agent: Entry; draft: string; blocked: boolean }) {
  const t = useT();
  const hint = t("background.replyTo", { name: agent.displayName });
  const queued = [...work.messages].filter(([, m]) => m.agent === agent.id && m.queued);
  return (
    <ComposerBox
      key={draft}
      plain
      draftKey={draft}
      blocked={blocked}
      // design-lint: allow H13 (states.md §4, background.md §3)
      placeholder={hint}
      label={hint}
      above={
        queued.length > 0 && (
          <ul className="m-0 flex flex-col border-b border-hair px-2 py-1">
            {queued.map(([key, m]) => (
              <li key={key} data-agent-queued="" className="flex h-row items-center gap-1 text-base text-text2">
                <Icon icon={Clock} className="size-icon-sm text-text3" />
                <span className="truncate" title={m.text}>
                  {m.text}
                </span>
              </li>
            ))}
          </ul>
        )
      }
      action={({ text }, send) => (
        <>
          {(text.trim() || !work.canStop(agent)) && <SendButton ready={!!text.trim() && !blocked} onSend={send} />}
          <StopButton work={work} item={agent} composer />
        </>
      )}
      onSend={(text) => message(work, agent.id, text)}
    />
  );
}

export function AgentPanel({
  work,
  session,
  agent,
  room,
  docked,
  card,
  interaction,
}: {
  work: Work;
  session: Session;
  agent: Entry;
  room: number;
  docked: boolean;
  card: Card | undefined;
  interaction: Timeline["card"];
}) {
  const t = useT();
  const closeReader = useStore((s) => s.closeReader);
  const close = () => closeReader(session.id);
  const width = usePanelWidth(room);
  const mode = work.composer(agent);
  const key = agentDraftKey(session.id, agent.id);
  const scroll = useTail<HTMLDivElement>(key);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const target = panel.current?.querySelector<HTMLElement>(".composer-block textarea") ?? scroll.current;
    target?.focus({ preventScroll: true });
  }, [scroll]);
  const parent = agent.parent;
  const back = parent ? () => showAgent(session.id, parent) : close;
  const error = work.errors.get(agent.id);
  return (
    <section
      ref={panel}
      data-agent-panel={agent.id}
      aria-label={agent.displayName}
      style={docked ? { width } : undefined}
      className={`relative flex min-h-0 min-w-0 flex-col bg-win ${docked ? "shrink-0 border-l border-hair" : "flex-1"}`}
    >
      {docked && <PanelEdge room={room} />}
      <header className={`flex h-bar shrink-0 items-center gap-1 px-2 text-small ${docked ? "" : "drag"}`}>
        {!docked && <LightsSpacer />}
        {(!docked || parent) && (
          <button
            type="button"
            aria-label={t("detail.back")}
            data-agent-back=""
            className="no-drag flex size-hit shrink-0 items-center justify-center rounded-item text-text2 hover:bg-fill"
            onClick={back}
          >
            <Icon icon={ChevronLeft} />
          </button>
        )}
        <Glyph group="agent" dot={agent.dot} />
        <span className="min-w-0 truncate font-semibold text-text" title={agent.displayName}>
          {agent.displayName}
        </span>
        {!mode && (
          <span data-readonly="" role="img" aria-label={t("background.a11y.readOnly")}>
            <Icon icon={LockKeyhole} className="size-icon-sm text-text3" />
          </span>
        )}
        <span className="flex-1" />
        {!mode && <StopButton work={work} item={agent} />}
        <Value item={agent} work={work} detail />
        {docked && <IconButton icon={X} label={t("a11y.close")} onClick={close} />}
      </header>
      {error && !mode && <WorkError code={error} fallback="errors.cannotStop" />}
      <div data-agent-scroll="" tabIndex={-1} ref={scroll} className="conversation-scroll min-h-0 flex-1 overflow-y-auto outline-none">
        <div className="mx-auto flex max-w-content flex-col gap-2 px-3 pt-3 pb-6">
          {!agent.launch && !work.sample && <Earlier session={session} />}
          {thread(work, agent).map((turn, index) => (
            <div key={turn.key} className="turn-blocks flex flex-col gap-2">
              {index === 0 ? (
                <Assignment turn={turn} session={session} />
              ) : (
                <div data-prompt="">
                  <FirstMessage turn={turn} />
                </div>
              )}
              {turn.took === undefined ? <StepList id={key} index={index} turn={turn} /> : <FoldedSteps id={key} index={index} turn={turn} took={turn.took} />}
              {turn.reply?.map((b, i) =>
                "error" in b ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: ordered reply blocks.
                  <ErrorCard key={i} session={session} error={b.error} />
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: ordered reply blocks.
                  "md" in b && <Markdown key={i} text={b.md} />
                ),
              )}
            </div>
          ))}
          <Messages agent={agent} work={work} />
        </div>
      </div>
      {(mode || card) && (
        <div className="bottom-area mx-auto flex w-full max-w-content shrink-0 flex-col gap-1 px-2 pb-3">
          {card && <PendingCard key={JSON.stringify([work.pending?.id, work.pending?.occurrence])} session={session} card={card} interaction={interaction} />}
          {mode && <WorkError code={error} fallback="errors.cannotStop" />}
          {mode && <AgentBox work={work} agent={agent} draft={key} blocked={mode === "reject"} />}
        </div>
      )}
    </section>
  );
}
