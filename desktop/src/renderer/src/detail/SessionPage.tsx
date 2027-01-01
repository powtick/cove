import { Goal } from "lucide-react";
import { type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentPanel } from "../background/AgentPanel";
import { BackgroundEntry } from "../background/Rows";
import { useSample } from "../background/sample";
import { CurrentWork, type Work } from "../background/state";
import { useInterrupting } from "../data/interrupts";
import { live as hubLive } from "../data/live";
import { readOlder, retrySessionFeed, useHasOlder, useSessionFeed, useTimeline } from "../data/page";
import { AttachmentPage } from "../files/AttachmentPage";
import { enlargedOf } from "../files/enlarge";
import { FilePanel } from "../files/FilePanel";
import { useT } from "../i18n";
import { type Attention, attentionOf, canRestoreFiles, type Session } from "../shared";
import { useStore } from "../store";
import type { Transcript } from "../transcript";
import { Button, Stop, Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { AsyncDock } from "./AsyncDock";
import { PendingCard } from "./Cards";
import { ClosedSessionBar } from "./ClosedSessionBar";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { type ConversationScroll, JumpToEnd, useConversationScroll } from "./ConversationScroll";
import { type Problem, useProblem } from "./connection";
import type { Found } from "./Detail";
import { putBack } from "./drafts";
import { type Preview, useExtras, useTranscript } from "./extras";
import { Loading } from "./Loading";
import { OpsBanner } from "./OpsBanner";
import { PageSession } from "./page-session";
import { QuestionScope } from "./QuestionScope";
import { Reader } from "./Reader";
import { fullPage, usePanels } from "./SessionPanels";
import { StepChecklist } from "./StepChecklist";
import { TerminalFace } from "./TerminalFace";
import { useNoticePanel } from "./useNoticePanel";

/** The running turn being interrupted from here: through the hub, or in the sample. */
function useStopping(id: string, turn: string | undefined): boolean {
  const sample = useExtras((s) => s.interrupting[id] === true);
  return useInterrupting(id, turn) || sample;
}

/*
 * A session's page: the conversation in one centered column and one bottom area under it (a card
 * the agent waits on sits in its own box above the input box), or the terminal face, which has no
 * bottom area. Shells only have the terminal face. The right panel (a plan or agent on the chat face, the
 * file panel beside either face, files.md §1) docks on the right when the window fits it beside a sidebar up
 * to its default width (a wider dragged sidebar narrows the conversation instead) and takes the page otherwise.
 *
 * Out of reach (the machine offline, the domain's hub unreachable or unusable) the state is unknown: no
 * card, no working line; only the bottom area says so (states.md §2), once the problem has lasted. A
 * rewind or a fork being previewed takes the bottom area for its confirmation.
 */
type PageProps = { found: Found; face: "chat" | "terminal" };
export function SessionPage(props: PageProps) {
  const problem = useProblem(props.found.session.machine);
  const timeline = useTimeline(props.found.session, props.found.live && !problem);
  const sample = useSample(props.found.session.id);
  return (
    <PageSession value={props.found.session.id}>
      <CurrentWork value={timeline?.work ?? sample}>
        <QuestionScope session={props.found.session}>
          <SessionBody {...props} problem={problem} timeline={timeline} />
        </QuestionScope>
      </CurrentWork>
    </PageSession>
  );
}

function SessionBody({ found, face, timeline, problem }: PageProps & { problem: Problem | null; timeline: ReturnType<typeof useTimeline> }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const { session, live } = found;
  const { reader, files, wide, room } = usePanels(found);
  const work = useContext(CurrentWork);
  // The sample's hub answering slowly (dev panel): the conversation stays on its way, as the App's does while it is read.
  const transcript = useTranscript(session, lang, timeline);
  const slowSample = useExtras((s) => s.slow && !timeline && !transcript.turns.some((t) => t.live));
  const interrupting = useStopping(session.id, timeline?.runningTurn);
  const feedState = useSessionFeed(session);
  const chat = useRef<HTMLDivElement>(null);
  const lastFace = useRef(face);
  useLayoutEffect(() => {
    if (lastFace.current === "terminal" && face === "chat") chat.current?.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)")?.focus({ preventScroll: true });
    lastFace.current = face;
  }, [face]);
  const preview = useExtras((s) => (s.preview?.id === session.id ? s.preview : null));
  const showPreview = useExtras((s) => s.showPreview);
  // Leaving the session drops its preview.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cleanup is what runs when the session changes.
  useEffect(() => () => showPreview(null), [session.id, showPreview]);
  useEffect(() => {
    if (preview) chat.current?.querySelector(`[data-turn="${preview.kind === "rewind" ? preview.to : preview.turn + 1}"]`)?.scrollIntoView({ block: "center" });
  }, [preview]);
  useNoticePanel(session.id, timeline, chat);
  const scroll = useConversationScroll(session.id, feedState);
  useBackTo(session, transcript, scroll, chat);
  const online = problem === null;
  const { showNotice, showFailure, interactive, controls } = chatState(feedState.phase, timeline, transcript, live, online);
  const attention: Attention = live && online ? attentionOf(session) : "idle";
  const terminal = face === "terminal";
  // Once shown, the terminal stays open under the conversation: turning back to it is instant and keeps its scroll position.
  const [keepTerminal, setKeepTerminal] = useState(terminal);
  if (terminal && !keepTerminal) setKeepTerminal(true);
  const card = live && online && !preview && (timeline || attention === "needs_you") ? transcript.pending : undefined;
  const { panel, page, mainCard, enlarged, under } = chatLayout({ session, files, reader: terminal ? null : reader, card, transcript, online, timeline, work, wide, room });
  if (page)
    return (
      <div className="relative flex min-h-0 flex-1">
        {keepTerminal && <TerminalFace session={session} shown={false} />}
        <div className="absolute inset-0 flex min-h-0">{page}</div>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className={`relative flex min-h-0 min-w-0 flex-1 ${under.faces.className}`} inert={under.faces.inert}>
        {keepTerminal && <TerminalFace session={session} shown={terminal} />}
        <div ref={chat} inert={terminal} className={`absolute inset-0 flex min-h-0 ${terminal ? "invisible" : ""}`}>
          {/* The column runs on under the title bar (its scrolled state blurs what passes under it). */}
          <div className={`@container -mt-bar flex min-h-0 min-w-0 flex-1 flex-col ${under.chat.className}`} inert={under.chat.inert}>
            <div ref={scroll.ref} tabIndex={-1} className="conversation-scroll outline-none min-h-0 flex-1 overflow-y-auto pt-bar" data-scroll="conversation">
              <div className="conversation-column">
                {showFailure && <FeedNotice session={session} phase="failed" />}
                {showNotice ? (
                  <FeedNotice session={session} phase={feedState.phase} />
                ) : slowSample ? (
                  <Loading key={session.id} label={t("detail.readingSession")} />
                ) : (
                  <Conversation
                    session={session}
                    attention={attention}
                    transcript={transcript}
                    live={interactive}
                    online={online}
                    caps={timeline?.caps}
                    turnIds={timeline?.turnIds}
                    interrupting={interrupting}
                    keepPlace={scroll.keepPlace}
                  />
                )}
              </div>
            </div>
            <div className="conversation-column relative shrink-0 pb-3">
              {!terminal && <JumpToEnd scroll={scroll} />}
              <SessionBottom toEnd={scroll.toEnd} found={found} preview={preview} card={mainCard} timeline={controls} transcript={transcript} problem={problem} />
            </div>
          </div>
          {panel}
          {reader?.kind === "plan" && !files && <Reader reader={reader} transcript={transcript} docked room={room} />}
        </div>
      </div>
      {files && <FilePanel session={session} panel={files} docked enlarged={enlarged} room={room} offline={!online} />}
    </div>
  );
}

/**
 * Back from a session a letter or a creation row opened (flows §10): the row clicked is put where it was in
 * the view, once it is drawn. Not among the turns read yet, the older pages are read until it is, or there are
 * none left (then the conversation stays at its end).
 */
function useBackTo(session: Session, transcript: Transcript, scroll: ConversationScroll, page: RefObject<HTMLElement | null>) {
  const backTo = useStore((s) => (s.backTo?.id === session.id ? s.backTo.anchor : null));
  const arrived = useStore((s) => s.arrived);
  const hasOlder = useHasOlder(session);
  const failed = useSessionFeed(session).older === "failed";
  useLayoutEffect(() => {
    if (!backTo || transcript.turns.length === 0) return;
    const row = page.current?.querySelector(`[data-scroll="conversation"] [data-anchor="${CSS.escape(backTo.key)}"]`);
    if (row) scroll.place(row, backTo.top);
    else if (hasOlder) {
      if (failed) return;
      readOlder(session.id);
      return;
    }
    arrived();
  }, [session.id, backTo, transcript, hasOlder, failed, scroll, arrived, page]);
}

function isTurnStopped(transcript: Transcript, session: Session, problem: Problem | null): boolean {
  const lastTurn = transcript.turns.at(-1);
  if (lastTurn?.stopped || lastTurn?.turnFailed || transcript.error) return true;
  const lastBlock = lastTurn?.reply?.at(-1);
  return !problem && attentionOf(session) === "error" && lastBlock !== undefined && "error" in lastBlock;
}

// A paused queue accepts prompts but refuses steering, including retries of a failed steer.
function asyncReplyCaps(timeline: ReturnType<typeof useTimeline>) {
  return timeline?.queuePaused ? { ...timeline.caps, steer: false } : timeline?.caps;
}

function SessionBottom({
  toEnd,
  found,
  preview,
  card,
  timeline,
  transcript,
  problem,
}: {
  toEnd: () => void;
  found: Found;
  preview: Preview | null;
  card: Transcript["pending"];
  timeline: ReturnType<typeof useTimeline>;
  transcript: Transcript;
  problem: Problem | null;
}) {
  const { session, live } = found;
  const work = useContext(CurrentWork);
  const entry = work && !problem;
  const pending = card && <PendingCard session={session} key={work && JSON.stringify([work.pending?.id, work.pending?.occurrence])} card={card} interaction={timeline?.card} />;
  // An existing card on the first snapshot is part of the page. Only subsequent arrivals enter.
  const loaded = useRef(false);
  useLayoutEffect(() => {
    if (!hubLive || timeline) loaded.current = true;
  }, [timeline]);
  if (!live) {
    return (
      <div className="bottom-area flex flex-col gap-1">
        <OpsBanner opKey={session.id} />
        <ClosedSessionBar session={session} />
      </div>
    );
  }
  if (transcript.startupBlocked && !problem && !card) return <StartupBlocked session={session} />;
  if (preview) return <PreviewBar preview={preview} session={session} transcript={transcript} />;
  return (
    <div className="bottom-area relative flex flex-col gap-1">
      <OpsBanner opKey={session.id} />
      {work ? (
        pending
      ) : (
        <Presence className={`card-stack flex min-h-0 flex-col ${loaded.current ? "card-arrives" : ""}`} exitClassName="card-leave flex min-h-0 flex-col">
          {pending}
        </Presence>
      )}
      <AsyncDock
        session={session}
        questions={transcript.asyncQuestions}
        hasBlockingCard={Boolean(card)}
        canCompose={!problem && timeline?.promptBlocked === undefined}
        working={work ? work.state.activity === "working" : session.phase === "running"}
        caps={asyncReplyCaps(timeline)}
      />
      <StepChecklist key={session.id} checklist={transcript.steps} hasCard={Boolean(card)} />
      <div className="composer-block flex shrink-0 flex-col rounded-composer bg-surface">
        {(transcript.goal || entry) && (
          <div data-bg-head="" className="flex min-w-0 items-center">
            {transcript.goal && <GoalRow text={transcript.goal.text} />}
            {entry && <BackgroundEntry work={work} />}
          </div>
        )}
        {(transcript.goal || (entry && work.count > 0)) && <div className="mx-2 border-t border-hair" />}
        <Composer
          timeline={timeline}
          stopped={isTurnStopped(transcript, session, problem)}
          failed={transcript.turns.some((turn) => turn.unsent && turn.unsent.canRetry !== false)}
          toEnd={toEnd}
          key={session.id}
          session={session}
          working={work ? work.state.activity === "working" : session.phase === "running"}
          pending={!!transcript.pending}
          problem={problem}
          mode={transcript.mode}
        />
      </div>
    </div>
  );
}

/** The device is waiting on an unrecognized screen. The draft stays with the session. */
function StartupBlocked({ session }: { session: Session }) {
  const t = useT();
  const setFace = useStore((s) => s.setFace);
  return (
    <div className="bottom-area">
      <div className="composer-block flex min-h-composer-line items-center rounded-composer bg-surface pr-(--strip-inset)" data-strip="">
        <span role="status" className="min-w-0 flex-1 px-2 text-base text-text3">
          {t("detail.startupBlocked", { agent: t(`agent.${session.agent}`) })}
        </span>
        <Button onClick={() => setFace(session.id, "terminal")}>{t("detail.openTerminal")}</Button>
      </div>
    </div>
  );
}

function chatState(phase: ReturnType<typeof useSessionFeed>["phase"], timeline: ReturnType<typeof useTimeline>, transcript: Transcript, live: boolean, online: boolean) {
  const cached = !!timeline && phase !== "live";
  return {
    showNotice: !timeline && online && needsNotice(phase, transcript),
    showFailure: cached && online && phase === "failed",
    interactive: live && !cached,
    controls: cached ? undefined : timeline,
  };
}

function needsNotice(phase: ReturnType<typeof useSessionFeed>["phase"], transcript: Transcript) {
  return phase === "failed" || (phase !== "idle" && phase !== "live" && !transcript.working && !transcript.error && transcript.turns.length === 0);
}

/**
 * Reading the session (states.md §3): nothing for `delay.load`, then the conversation's still shape where
 * it will be; a failed read says so in the same place with Retry.
 */
function FeedNotice({ session, phase }: { session: Session; phase: ReturnType<typeof useSessionFeed>["phase"] }) {
  const t = useT();
  if (phase === "failed") {
    return (
      <div role="status" className="flex items-center gap-1 pt-3 text-base text-text2 select-text">
        <span>{t("detail.readSessionFailed")}</span>
        <Button onClick={() => retrySessionFeed(session)}>{t("conn.retry")}</Button>
      </div>
    );
  }
  return <Loading label={t("detail.readingSession")} />;
}

function GoalRow({ text }: { text: string }) {
  const t = useT();
  return (
    <div className="flex h-row min-w-0 flex-1 items-center gap-1 px-2 text-base only:pt-tight">
      <Icon icon={Goal} className="text-text3" />
      <span className="shrink-0 text-text3">{t("goal.label")}</span>
      <span className="min-w-0 truncate text-text2" title={text}>
        {text}
      </span>
    </div>
  );
}

/**
 * A rewind or a fork waiting in place: what it does, then the action (red for a rewind, which loses
 * the turns after) and Cancel. An agent that can restore files offers “Roll back file changes too” (on by default);
 * the others keep the files and the line says so. Once rewound, the first message taken back is in
 * the box again, selected, to be changed and sent (ABP `returns_text`).
 */
function PreviewBar({ preview, session, transcript }: { preview: Preview; session: Session; transcript: Transcript }) {
  const t = useT();
  const confirm = useExtras((s) => s.confirm);
  const showPreview = useExtras((s) => s.showPreview);
  const [files, setFiles] = useState(true);
  const rewind = preview.kind === "rewind";
  const restorable = rewind && (preview.hub ? Array.isArray(preview.hub.files) && preview.hub.files.includes("restore") : canRestoreFiles(session.agent));
  const after = rewind ? (preview.hub?.turns.length ?? transcript.turns.length - preview.to) : 0;
  const text = !rewind
    ? t("history.forkStop")
    : restorable
      ? after === 1
        ? t("history.rewindStop1")
        : t("history.rewindStop", { n: after })
      : after === 1
        ? t("history.rewindKeep1")
        : t("history.rewindKeep", { n: after });
  const ok = () => {
    if (!rewind) return confirm();
    if (!preview.hub) {
      const back = transcript.turns[preview.to];
      if (back?.from.kind === "you" && back.text) putBack(session.id, back.text, back.attachments ?? []);
    }
    confirm(restorable && files ? "restore" : "keep");
  };
  const extra = restorable ? (
    // biome-ignore lint/a11y/noLabelWithoutControl: the switch inside is the control; the words toggle it too.
    <label className="flex shrink-0 items-center gap-1 text-base text-text2">
      <Switch checked={files} onChange={setFiles} label={t("history.rewindFiles")} />
      {t("history.rewindFiles")}
    </label>
  ) : undefined;
  return (
    <div className="bottom-area flex items-center rounded-composer bg-surface py-1 pr-1 pl-2 shadow-dock">
      <Stop spread tone={rewind ? "danger" : "primary"} text={text} extra={extra} action={t(rewind ? "history.rewindOk" : "history.forkOk")} onConfirm={ok} onCancel={() => showPreview(null)} />
    </div>
  );
}

/** What an enlarged panel covers: kept exactly as it was (no reflow, no remount), but neither seen nor reached. */
const covered = (on: boolean) => ({ className: on ? "invisible" : "", inert: on });

function chatLayout(props: Parameters<typeof fullPage>[0] & { work: Work | undefined; wide: boolean; room: number }) {
  const { session, files, reader, work, wide, room, card } = props;
  // Enlarged (files.md §1), the file panel covers both faces and an attachment the conversation beside it.
  const enlarged = enlargedOf(wide, files, reader);
  const agent = reader?.kind === "agent" && !files ? work?.byId.get(reader.agent) : undefined;
  const panel = agent?.group === "agent" && work && (
    <AgentPanel
      key={JSON.stringify([work.session, work.epoch, agent.id])}
      work={work}
      agent={agent}
      session={session}
      docked={wide}
      room={room}
      card={agent.request ? card : undefined}
      interaction={props.timeline?.card}
    />
  );
  // An attachment's file page takes the panel's place the same way (files.md §8).
  const attachment = reader?.kind === "attachment" && !files ? reader.attachment : undefined;
  const page =
    panel ||
    (attachment && <AttachmentPage session={session.id} key={`${attachment.hubId ?? ""}/${attachment.ref ?? attachment.name}`} file={attachment} docked={wide} enlarged={enlarged} room={room} />);
  return {
    panel: page,
    page: !wide && (page || fullPage(props)),
    mainCard: agent?.request ? undefined : card,
    enlarged,
    under: { faces: covered(enlarged && !!files), chat: covered(enlarged) },
  };
}
