import { ArrowUp, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { cancelInputOnHub, interruptOnHub, resumeInputQueueOnHub, sendInputNowOnHub, setConfigOnHub, steerOnHub } from "../data/actions";
import { useInterrupting } from "../data/interrupts";
import { live, outbox } from "../data/live";
import { operationError } from "../data/messages";
import { dropOutgoing, resendOutgoing, useOutgoing, useSwitchError } from "../data/outbox";
import type { useTimeline } from "../data/page";
import type { PromptBlock, QueuedItem } from "../data/timeline";
import { unscoped } from "../data/view";
import { useFileSearch } from "../files/store";
import { useT } from "../i18n";
import { hasAppUpdate, useAppUpdate } from "../settings/update";
import { canAttachFiles, canSteer, hasModel, type Session, type Translate } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { maxAttachmentsFor, useAttachLimit } from "./attach-limit";
import { ModelPicker, ModelPill, ModePill, useModel } from "./Choices";
import { ComposerBox } from "./ComposerBox";
import { HubQueueList, PreviewQueueList, type Queued } from "./ComposerQueue";
import { type Problem, problemAction, problemText } from "./connection";
import { type Picked, putBack, restoreInputs, useRestoredDraft } from "./drafts";
import { useExtras } from "./extras";
import { hubSubmit } from "./hub-composer";
import { Pills } from "./SessionPills";
import { useSessionModels } from "./use-model-menu";

/** Queued messages carry an id so withdrawing one keeps the others' rows (preview mode). */
const queues = new Map<string, Queued[]>();
let queuedSeq = 0;

function promptNote(t: Translate, reason: PromptBlock | undefined): string | undefined {
  return reason ? operationError(t, reason) : undefined;
}

function BusyActions({
  text,
  files,
  working,
  canInterrupt,
  interrupting,
  blocked,
  onQueue,
  onInterrupt,
}: {
  text: string;
  files: Picked[];
  working: boolean;
  canInterrupt: boolean;
  /** Already asked: the button greys and sends nothing more (flows §4). */
  interrupting: boolean;
  blocked: boolean;
  onQueue: () => void;
  onInterrupt: () => void;
}) {
  const t = useT();
  const hasContent = text.trim() !== "" || files.length > 0;
  return (
    <span className="flex items-center gap-tight">
      {hasContent && (
        <button
          type="button"
          onClick={onQueue}
          disabled={blocked}
          className="flex h-hit items-center rounded-pill bg-fill2 px-2 text-small text-text outline-none hover:bg-sel focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          {t("detail.queue")}
        </button>
      )}
      {canInterrupt && (working || !hasContent) ? (
        <button
          type="button"
          aria-label={t("detail.interrupt")}
          title={t("detail.interrupt")}
          onClick={onInterrupt}
          disabled={interrupting}
          className="flex size-send items-center justify-center rounded-pill bg-text text-win outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:bg-fill2 disabled:text-text3"
        >
          <Square className="size-icon-sm" fill="currentColor" strokeWidth={0} aria-hidden="true" />
        </button>
      ) : (
        !hasContent && (
          <button type="button" disabled aria-label={t("detail.send")} className="flex size-send items-center justify-center rounded-pill bg-fill2 text-text3">
            <Icon icon={ArrowUp} />
          </button>
        )
      )}
    </span>
  );
}

function useHubQueueOps(id: string, canQueueEdit: boolean, recallAll: boolean, toEnd: () => void, restore: (text: string, files: Picked[]) => void) {
  const handleHubSteer = (item: QueuedItem) => {
    if ("local" in item) return;
    toEnd();
    if (canQueueEdit) return runDetached("input.send_now", sendInputNowOnHub(id, item.id));
    runDetached(
      "session.steer",
      cancelInputOnHub(id, item.id).then((ok) => (ok ? steerOnHub(id, item.raw.parts) : false)),
    );
  };

  const handleHubWithdraw = (item: QueuedItem) => {
    if ("local" in item) {
      dropOutgoing(id, item.id);
      restore(item.text, [...item.local.files]);
      return;
    }
    runDetached(
      "input.cancel",
      cancelInputOnHub(id, item.id, !!item.raw.native && recallAll).then((rows) => {
        if (rows) restoreInputs(id, rows.length ? rows : [item.raw]);
      }),
    );
  };
  return { handleHubSteer, handleHubWithdraw };
}

/**
 * What the box says and does while nothing can be sent (states.md §2): the sentence as its placeholder,
 * and Retry or Update App in the send button's place where an action helps. Otherwise its placeholder names the agent.
 */
function useBoxState(session: Session, problem: Problem | null) {
  const t = useT();
  const canUpdate = hasAppUpdate(useAppUpdate());
  const action = problem ? problemAction(t, problem, canUpdate) : null;
  return {
    note: problem ? problemText(t, problem) : undefined,
    // design-lint: allow H13 (the session box's one placeholder, states.md §4)
    placeholder: t("detail.replyTo", { agent: t(`agent.${session.agent}`) }),
    retry: action ? <Button onClick={action.run}>{action.label}</Button> : undefined,
  };
}

interface ComposerProps {
  timeline: ReturnType<typeof useTimeline>;
  toEnd: () => void;
  session: Session;
  working: boolean;
  pending: boolean;
  failed: boolean;
  stopped: boolean;
  /** What keeps it from sending, once it is said (detail/connection.ts). */
  problem: Problem | null;
  mode?: string | undefined;
}

/** The app uses reported capabilities; sample sessions keep their own local actions. */
export function Composer(props: ComposerProps) {
  return live !== null && unscoped(props.session.id) !== null ? <HubComposer {...props} /> : <PreviewComposer {...props} />;
}

function useQueueResume(id: string, toEnd: () => void, timeline: ReturnType<typeof useTimeline>, disabled: boolean) {
  const paused = timeline?.queuePaused;
  const first = timeline?.pendingInputs[0];
  const held = first && "local" in first && first.local.paused ? first.id : undefined;
  const [resuming, setResuming] = useState(false);
  const resume = () => {
    if (held && outbox && !paused) {
      toEnd();
      runDetached("session.send", resendOutgoing(outbox, id, held));
      return;
    }
    setResuming(true);
    runDetached(
      "input.resume",
      resumeInputQueueOnHub(id).finally(() => setResuming(false)),
    );
  };
  return !disabled && !resuming && (held || (paused && timeline?.caps.queue)) ? resume : undefined;
}

function HubComposer({ timeline, toEnd, session, working, pending, failed, problem }: ComposerProps) {
  const t = useT();
  const mention = useFileSearch(session);
  const caps = timeline?.caps;
  const domain = unscoped(session.id)?.hub;
  const limit = useAttachLimit(domain);
  const box = useBoxState(session, problem);
  const offline = problem !== null;
  const readOnly = timeline?.promptBlocked !== undefined;
  const disabled = offline || readOnly;
  const note = box.note ?? promptNote(t, timeline?.promptBlocked);
  const paused = timeline?.queuePaused;
  const canQueueEdit = !disabled && !failed && !paused && caps?.queueEdit === true;
  const restored = useRestoredDraft((s) => s[session.id] ?? 0);
  const [draftRev, setDraftRev] = useState(0);
  const restore = (text: string, files: Picked[] = []) => {
    putBack(session.id, text, files);
    setDraftRev((n) => n + 1);
  };
  const queue = working || pending || failed || !!paused || !!timeline?.pendingInputs.length || timeline?.transcript.turns.some((t) => t.sending) === true;
  const switching = useOutgoing(session.id).find((o) => o.switching && !o.unsent && !o.accepted && !o.paused)?.switching;
  const refused = useSwitchError(session.id);
  const resume = useQueueResume(session.id, toEnd, timeline, disabled || failed);
  const { handleHubSteer, handleHubWithdraw } = useHubQueueOps(session.id, canQueueEdit, caps?.recallAll === true, toEnd, restore);

  const interrupting = useInterrupting(session.id, timeline?.runningTurn);
  const onInterrupt = () => runDetached("session.interrupt", interruptOnHub(session.id));
  const model = useSessionModels(session, timeline?.config);
  const blocked = !timeline || model.saving || !!switching;
  const sendHubMessage = hubSubmit(session.id, caps, queue, model.change);
  const setConfig = (id: string, value: string) => runDetached("session.set_config", setConfigOnHub(session.id, id, value));
  const action = busyAction({
    working,
    pending,
    blocked,
    // Only with the turn to name: before the session's timeline has it, there is nothing to stop yet.
    canInterrupt: caps?.interrupt === true && timeline?.runningTurn !== undefined,
    interrupting,
    onInterrupt,
  });
  const above = (
    <>
      {switching && (
        <div role="status" data-switching="" className="px-2 pt-1 text-small text-text2">
          {t("detail.models.switching", { model: switching.model })}
        </div>
      )}
      <HubQueueList
        items={timeline?.pendingInputs ?? []}
        working={working}
        resume={resume}
        steerable={!disabled && !failed && !paused && !pending && working && caps?.steer === true}
        canQueueEdit={canQueueEdit && !pending && !working}
        canCancel={!offline && caps?.queue === true}
        onSteer={handleHubSteer}
        onWithdraw={handleHubWithdraw}
      />
    </>
  );

  return (
    <ComposerBox
      key={`${draftRev}:${restored}:${!!refused}`}
      bare
      mention={mention}
      draftKey={session.id}
      label={t("detail.composer")}
      above={above}
      disabled={disabled}
      heldText={switching?.text}
      blocked={blocked}
      note={note}
      // design-lint: allow H13 (states.md §4)
      placeholder={box.placeholder}
      retry={box.retry}
      attach={caps?.attach && !disabled && !switching ? { limit, asFiles: !model.image, allowFiles: caps.attachFiles, maxFiles: maxAttachmentsFor(domain, caps.maxAttachments) } : null}
      left={<Pills config={model.left} working={working || pending || !!switching} onSelect={setConfig} />}
      right={
        hasModel(session.agent) && (
          <ModelPicker
            choice={model.choice}
            groups={model.groups}
            label={model.label}
            busy={working || pending}
            onChoose={model.choose}
            disabled={model.saving || !!switching || disabled || !model.online}
            retry={model.retry}
          />
        )
      }
      onSend={(text, files) => {
        if (!queue) toEnd();
        sendHubMessage(text, files);
      }}
      {...(action ? { action } : {})}
    />
  );
}

function PreviewComposer({ toEnd, session, working, pending, failed, stopped, problem, mode }: ComposerProps) {
  const t = useT();
  const mention = useFileSearch(session);
  const send = useExtras((s) => s.send);
  const domain = useStore((s) => s.snap.machines.find((m) => m.id === session.machine)?.domain);
  const limit = useAttachLimit(domain);
  const queue = useStore((s) => s.queue);
  const interrupt = useExtras((s) => s.interrupt);
  const interrupting = useExtras((s) => s.interrupting[session.id] === true);
  const box = useBoxState(session, problem);
  const offline = problem !== null;
  const menu = useModel(session.id, session.agent, domain, session.machine);
  const [queued, setQueued] = useState(() => queues.get(session.id) ?? []);
  const [draftRev, setDraftRev] = useState(0);
  const setQ = (next: Queued[]) => {
    queues.set(session.id, next);
    setQueued(next);
  };
  const discarded = useExtras((s) => s.discarded[session.id]);
  const paused = discarded && !working && !pending && queued.length > 0;
  useEffect(() => {
    if (paused || working || pending || failed || offline || interrupting || !queued[0] || queues.get(session.id) !== queued) return;
    if (stopped && session.nativeQueue?.interrupt === "return") {
      queues.set(session.id, []);
      setQueued([]);
      putBack(
        session.id,
        queued
          .map((row) => row.text)
          .filter(Boolean)
          .join("\n"),
        queued.flatMap((row) => row.files),
      );
      setDraftRev((n) => n + 1);
      return;
    }
    const [next, ...rest] = queued;
    if (!next) return;
    queues.set(session.id, rest);
    setQueued(rest);
    toEnd();
    send(session, next.text, next.files);
  }, [paused, stopped, toEnd, working, pending, failed, offline, interrupting, queued, send, session]);
  const group = working && !pending && session.nativeQueue?.recall === "all";
  const enqueue = (text: string, files: Picked[]) => {
    queuedSeq += 1;
    setQ([...queued, { id: queuedSeq, text: text.trim(), files }]);
    queue(session.id);
  };
  const action = busyAction({ working, pending, blocked: false, canInterrupt: true, interrupting, onInterrupt: () => interrupt(session) });

  return (
    <ComposerBox
      key={draftRev}
      bare
      draftKey={session.id}
      label={t("detail.composer")}
      above={
        <PreviewQueueList
          items={queued}
          resume={
            paused && !failed && !offline
              ? (q) => {
                  setQ(queued.slice(1));
                  toEnd();
                  send(session, q.text, q.files);
                }
              : undefined
          }
          native={working && !pending}
          steerable={!failed && !pending && working && canSteer(session.agent)}
          onSteer={(q) => {
            setQ(group ? [] : queued.filter((other) => other.id !== q.id));
            toEnd();
            const selected = group ? queued : [q];
            send(
              session,
              selected.map((row) => row.text).join("\n"),
              selected.flatMap((row) => row.files),
              "steer",
            );
          }}
          onWithdraw={(q) => {
            const selected = group ? queued : [q];
            putBack(
              session.id,
              selected
                .map((row) => row.text)
                .filter(Boolean)
                .join("\n"),
              selected.flatMap((row) => row.files),
            );
            setQ(group ? [] : queued.filter((other) => other.id !== q.id));
            setDraftRev((n) => n + 1);
          }}
        />
      }
      disabled={offline}
      note={box.note}
      // design-lint: allow H13 (states.md §4)
      placeholder={box.placeholder}
      retry={box.retry}
      attach={canAttachFiles(session.agent) && !offline ? { limit, maxFiles: maxAttachmentsFor(domain), asFiles: !menu.choice.image } : null}
      left={hasModel(session.agent) && <ModePill agent={session.agent} choiceKey={session.id} mode={mode} />}
      right={hasModel(session.agent) && <ModelPill menu={menu} choiceKey={session.id} agent={session.agent} />}
      mention={mention}
      onSend={(text, files) => {
        if (working || pending || failed || paused) return enqueue(text, files);
        toEnd();
        send(session, text, files);
      }}
      {...(action ? { action } : {})}
    />
  );
}

function busyAction({
  pending,
  working,
  blocked,
  canInterrupt,
  interrupting = false,
  onInterrupt,
}: {
  pending: boolean;
  working: boolean;
  blocked: boolean;
  canInterrupt: boolean;
  interrupting?: boolean;
  onInterrupt: () => void;
}) {
  if (!pending && !working) return undefined;
  return ({ text, files }: { text: string; files: Picked[] }, send: () => void) => (
    <BusyActions
      text={text}
      files={files}
      working={working}
      blocked={blocked || files.some((f) => f.upload !== undefined)}
      canInterrupt={canInterrupt}
      interrupting={interrupting}
      onInterrupt={onInterrupt}
      onQueue={send}
    />
  );
}
