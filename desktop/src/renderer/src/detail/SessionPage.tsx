import { Archive, Goal } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { agentIdOf } from "../../../shared/agents";
import { runDetached } from "../../../shared/detached";
import { AgentPanel } from "../background/AgentPanel";
import { BackgroundEntry } from "../background/Rows";
import { useSample } from "../background/sample";
import { CurrentWork, type Work } from "../background/state";
import { configPills } from "../data/config-pills";
import { useInterrupting } from "../data/interrupts";
import { fetchResumePreviewOnHub, resumeSessionOnHub, useListsState } from "../data/lists-state";
import { live as hubLive } from "../data/live";
import { type ModelPick, menuItem, modelConfig, stampedModel } from "../data/model-menu";
import { readOlder, retrySessionFeed, useHasOlder, useSessionFeed, useTimeline } from "../data/page";
import { unscoped } from "../data/view";
import { FilePanel } from "../files/FilePanel";
import { useT } from "../i18n";
import { type Attention, attentionOf, canRestoreFiles, relativeTime, restoreNeeds, type Session } from "../shared";
import { useStore } from "../store";
import type { Transcript } from "../transcript";
import { Button, Select, Stop, Switch } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { AsyncDock } from "./AsyncDock";
import { PendingCard } from "./Cards";
import { ModelPicker } from "./Choices";
import { Composer } from "./Composer";
import { Conversation } from "./Conversation";
import { type ConversationScroll, JumpToEnd, useConversationScroll } from "./ConversationScroll";
import { type Problem, useProblem } from "./connection";
import type { Found } from "./Detail";
import { putBack } from "./drafts";
import { type Preview, useExtras, useTranscript } from "./extras";
import { Loading } from "./Loading";
import { OpsBanner } from "./OpsBanner";
import { Reader } from "./Reader";
import { fullPage, usePanels } from "./SessionPanels";
import { StepChecklist } from "./StepChecklist";
import { TerminalFace } from "./TerminalFace";
import { useModelMenu } from "./use-model-menu";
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
    <CurrentWork value={timeline?.work ?? sample}>
      <SessionBody {...props} problem={problem} timeline={timeline} />
    </CurrentWork>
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
    if (preview) document.querySelector(`[data-turn="${preview.turn + 1}"]`)?.scrollIntoView({ block: "center" });
  }, [preview]);
  useNoticePanel(session.id, timeline);
  const scroll = useConversationScroll(session.id, feedState);
  useBackTo(session, transcript, scroll);
  const online = problem === null;
  const { showNotice, showFailure, interactive, controls } = chatState(feedState.phase, timeline, transcript, live, online);
  const attention: Attention = live && online ? attentionOf(session) : "idle";
  const terminal = face === "terminal";
  // Once shown, the terminal stays open under the conversation: turning back to it is instant and keeps its scroll position.
  const [keepTerminal, setKeepTerminal] = useState(terminal);
  if (terminal && !keepTerminal) setKeepTerminal(true);
  const card = live && online && !preview && (timeline || attention === "needs_you") ? transcript.pending : undefined;
  const { panel, page, mainCard } = chatLayout({ session, files, reader: terminal ? null : reader, card, transcript, online, timeline, work, wide, room });
  if (page)
    return (
      <div className="relative flex min-h-0 flex-1">
        {keepTerminal && <TerminalFace session={session} shown={false} />}
        <div className="absolute inset-0 flex min-h-0">{page}</div>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1">
        {keepTerminal && <TerminalFace session={session} shown={terminal} />}
        <div ref={chat} inert={terminal} className={`absolute inset-0 flex min-h-0 ${terminal ? "invisible" : ""}`}>
          {/* The column runs on under the title bar (its scrolled state blurs what passes under it). */}
          <div className="@container -mt-bar flex min-h-0 min-w-0 flex-1 flex-col">
            <div ref={scroll.ref} tabIndex={-1} className="conversation-scroll outline-none min-h-0 flex-1 overflow-y-auto pt-bar" data-scroll="conversation">
              <div className="conversation-column">
                {showFailure && <FeedNotice phase="failed" />}
                {showNotice ? (
                  <FeedNotice phase={feedState.phase} />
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
      {files && <FilePanel session={session} panel={files} docked room={room} offline={!online} />}
    </div>
  );
}

/**
 * Back from a session a letter or a creation row opened (flows §10): the row clicked is put where it was in
 * the view, once it is drawn. Not among the turns read yet, the older pages are read until it is, or there are
 * none left (then the conversation stays at its end).
 */
function useBackTo(session: Session, transcript: Transcript, scroll: ConversationScroll) {
  const backTo = useStore((s) => (s.backTo?.id === session.id ? s.backTo.anchor : null));
  const arrived = useStore((s) => s.arrived);
  const hasOlder = useHasOlder(session);
  const failed = useSessionFeed(session).older === "failed";
  useLayoutEffect(() => {
    if (!backTo || transcript.turns.length === 0) return;
    const row = document.querySelector(`[data-scroll="conversation"] [data-anchor="${CSS.escape(backTo.key)}"]`);
    if (row) scroll.place(row, backTo.top);
    else if (hasOlder) {
      if (failed) return;
      readOlder();
      return;
    }
    arrived();
  }, [backTo, transcript, hasOlder, failed, scroll, arrived]);
}

function isTurnStopped(transcript: Transcript, session: Session, problem: Problem | null): boolean {
  const lastTurn = transcript.turns.at(-1);
  if (lastTurn?.stopped || transcript.error) return true;
  const lastBlock = lastTurn?.reply?.at(-1);
  return !problem && attentionOf(session) === "error" && lastBlock !== undefined && "error" in lastBlock;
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
        <Closed session={session} />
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
        caps={timeline?.caps}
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
        <Button onClick={() => setFace("terminal")}>{t("detail.openTerminal")}</Button>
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
function FeedNotice({ phase }: { phase: ReturnType<typeof useSessionFeed>["phase"] }) {
  const t = useT();
  if (phase === "failed") {
    return (
      <div role="status" className="flex items-center gap-1 pt-3 text-base text-text2 select-text">
        <span>{t("detail.readSessionFailed")}</span>
        <Button onClick={retrySessionFeed}>{t("conn.retry")}</Button>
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
  const after = preview.hub?.turns ? preview.hub.turns.length : transcript.turns.length - 1 - preview.turn;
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
      const back = transcript.turns[preview.turn + 1];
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

/**
 * A closed session's bottom line: when it was closed (“Just closed”, “Closed Nov 26”) and “Resume session”. In the App,
 * calls `_cove/session/resume_preview` to check whether its worktree needs checkout, a new location (`main` /
 * `new_branch`), or service reset.
 */
function Closed({ session }: { session: Session }) {
  const t = useT();
  const restore = useStore((s) => s.restore);
  const isHub = hubLive !== null && unscoped(session.id) !== null;
  const previewState = useListsState((s) => (isHub ? s.resumePreviews[session.id] : undefined));
  useEffect(() => {
    if (isHub) runDetached("session.resume_preview", fetchResumePreviewOnHub(session.id));
  }, [isHub, session.id]);

  const fallbackNeeds = useStore((s) => restoreNeeds(s.snap, session.id));
  const needs = isHub ? (previewState?.locationRequiredBranch !== undefined ? "location" : (previewState?.preview?.needs ?? fallbackNeeds)) : fallbackNeeds;
  const branchName = previewState?.locationRequiredBranch || previewState?.preview?.branch || session.branch;
  const main = useStore((s) => s.snap.worktrees.find((w) => w.machine === session.machine && w.repo === session.repo && w.main)?.branch);
  const deviceOffline = isHub && previewState?.preview?.device_online === false;
  const serviceRemoved = isHub && previewState?.preview?.service_removed === true;
  const restoring = previewState?.restoring === true;
  const { canResume, selection, picker } = useReplacement(session, serviceRemoved, deviceOffline || restoring);
  const lang = useStore((s) => s.lang);
  const now = useStore((s) => s.snap.now);
  const zone = useStore((s) => s.snap.time_zone);
  // “Just closed”“Closed Nov 26” (components §7): when it was closed, as the list says when something last happened.
  const closedWhen = relativeTime(session.closed_at ?? now, now, lang, t, zone);

  const previewOptions = [...(main ? [main] : []), session.branch];
  const [previewPlace, setPreviewPlace] = useState(previewOptions[0] ?? session.branch);
  const [hubLocation, setHubLocation] = useState<"main" | "new_branch">("main");

  const onRestore = () => {
    if (!canResume) return;
    if (!isHub) {
      restore(session.id, needs === "location" ? previewPlace : undefined);
      return;
    }
    runDetached(
      "session.resume",
      resumeSessionOnHub(session.id, {
        ...(needs === "location" ? { location: hubLocation } : {}),
        ...selection,
      }),
    );
  };

  return (
    <div className="bottom-area flex min-h-hit flex-wrap items-center gap-1 rounded-composer bg-surface py-tight pr-tight pl-2 text-base text-text2 shadow-dock">
      <Icon icon={Archive} className="text-text3" />
      <span>{t("detail.closedAt", { when: closedWhen })}</span>
      {deviceOffline && <span className="text-text3">· {t("restore.deviceOffline")}</span>}
      {previewState?.error === "already_live" && <span className="text-text3">· {t("errors.alreadyLive")}</span>}
      {picker}
      {needs === "checkout" && <span className="text-text3">· {t("restore.checkout", { branch: branchName })}</span>}
      {needs === "location" && (
        <>
          <span className="text-text3">· {t("restore.gone", { branch: branchName })}</span>
          <span className="text-text3">· {t("restore.pick")}</span>
          {isHub ? (
            <Select
              label={t("restore.pick")}
              value={hubLocation}
              options={["main", "new_branch"] as const}
              name={(loc) => (loc === "main" ? (main ?? "main") : t("restore.newBranch", { branch: branchName }))}
              onChange={(loc) => setHubLocation(loc)}
            />
          ) : (
            <Select
              label={t("restore.pick")}
              value={previewPlace}
              options={previewOptions}
              name={(b) => (b === session.branch ? t("restore.newBranch", { branch: b }) : b)}
              onChange={setPreviewPlace}
            />
          )}
        </>
      )}
      <span className="flex-1" />
      <Button disabled={deviceOffline || restoring || !canResume || !!previewState?.loading || previewState?.error === "already_live"} onClick={onRestore}>
        {t("detail.resumeSession")}
      </Button>
    </div>
  );
}

function useReplacement(session: Session, serviceRemoved: boolean, disabled: boolean) {
  const t = useT();
  const archived = useSessionFeed(session).snapshot?.session;
  const removedName = stampedModel(archived?.ext);
  const menu = useModelMenu(hubLive, session.machine, serviceRemoved ? (archived?.agent.id ?? agentIdOf(session.agent)) : undefined);
  const groups = menu.groupsFor(configPills(menu.config).model);
  const [replacement, setReplacement] = useState<ModelPick>();
  const item = replacement && menuItem(groups, replacement);
  const selected = item && replacement && (item.efforts.length ? item.efforts.includes(replacement.effort) : !replacement.effort) ? replacement : undefined;
  const canResume = !serviceRemoved || (!!selected && menu.online);
  const selection = serviceRemoved && selected ? { service: selected.service, config: modelConfig(selected) } : {};
  const picker = serviceRemoved && (
    <>
      <span className="text-text3">
        · {removedName ? t("restore.modelRemoved", { model: removedName }) : t("restore.serviceRemoved")} · {t("restore.pick")}
      </span>
      <ModelPicker
        choice={selected ?? { service: null, model: "", effort: "" }}
        groups={groups}
        label={menu.label}
        onChoose={(choice) => {
          menu.remember(choice);
          setReplacement(choice);
        }}
        emptyLabel={t("restore.chooseModel")}
        disabled={!menu.online || disabled || (!groups.length && !menu.retry)}
        retry={menu.retry}
      />
    </>
  );
  return { canResume, selection, picker };
}

function chatLayout(props: Parameters<typeof fullPage>[0] & { work: Work | undefined; wide: boolean; room: number }) {
  const { session, files, reader, work, wide, room, card } = props;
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
  return { panel, page: !wide && (panel || fullPage(props)), mainCard: agent?.request ? undefined : card };
}
