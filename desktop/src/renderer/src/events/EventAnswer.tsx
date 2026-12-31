import { useLayoutEffect, useRef, useState } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { NO_LAUNCH } from "../data/launch";
import { live } from "../data/live";
import { scoped } from "../data/view";
import { AgentPill } from "../detail/Choices";
import { TargetChips } from "../detail/NewSessionTarget";
import { madeWith, startAgent } from "../detail/new-session";
import { WorkingLine } from "../detail/WorkingLine";
import { useT } from "../i18n";
import { CardBox, CardFailure } from "../inbox/Card";
import { moveShown } from "../inbox/store";
import { useModuleDomains } from "../nav/modules";
import { newRequestId } from "../plugins/api";
import { failureText } from "../plugins/text";
import { deviceTarget, type Matter } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { DestinationPicker } from "./DestinationPicker";
import { deliver, eventsOf, isUnanswered, winnerOf } from "./deliver";
import type { EventContent } from "./EventCard";
import { dismissEvent, type Given, giveEvent, keyOf, type Source, updateEvent, useEventDraft, useEventPanel } from "./panel";
import { rememberStart, targetOf, useStart } from "./start";

/** The box is being written in, until the focus is out of the action area and of every menu it opened with nothing written. */
function useWriting(draft: { readonly text: string }, prompt: string | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const [writing, write] = useState(false);
  // The plugin's suggestion stands in the box while it is written in, selected; left as it is it was never written.
  const [suggested, suggest] = useState(false);
  const leaving = useRef(0);
  const field = () => box.current?.querySelector("textarea") ?? null;
  useLayoutEffect(() => {
    if (suggested) box.current?.querySelector("textarea")?.select();
  }, [suggested]);
  return {
    box,
    field,
    text: suggested ? (prompt ?? "") : draft.text,
    writing,
    begin: () => {
      if (writing || draft.text.trim()) return;
      write(true);
      if (prompt) suggest(true);
    },
    typed: () => {
      write(true);
      suggest(false);
    },
    end: () => {
      write(false);
      suggest(false);
    },
    // From one part of the area to another, a menu's too, the focus comes back in the same frame.
    held: {
      onFocus: () => cancelAnimationFrame(leaving.current),
      onBlur: () => {
        cancelAnimationFrame(leaving.current);
        leaving.current = requestAnimationFrame(() => {
          // Another window or app has it: it comes back here.
          if (!document.hasFocus()) return;
          write(false);
          suggest(false);
        });
      },
    },
  };
}

/** The action area of an event: later or done, and once something is written where it goes. */
export function EventAnswer({
  source,
  content,
  matter,
  leave,
  onSent,
}: {
  source: Source;
  content: EventContent;
  /** What waits in the inbox with it; none once it is dealt with. */
  matter: Matter | undefined;
  leave: () => void;
  onSent: (session: string) => void;
}) {
  const t = useT();
  const { domain, plugin } = source;
  const { current, info, offers } = content;
  const key = keyOf(source);
  const draft = useEventDraft(key);
  const { busy, to = content.to } = draft;
  const start = useStart(domain, to.mode === "new_topic");
  const enabled = useModuleDomains("topics");
  const out = useStore((s) => s.snap.domains.find((d) => d.id === domain)?.hub !== undefined);
  const progress = useZustand(live?.link(domain)?.launches.store ?? NO_LAUNCH, (s) => (draft.last ? s.requests.get(draft.last.params.request_id) : undefined));
  const { box, field, text, writing, begin, typed, end, held } = useWriting(draft, info.manifest.events.find((one) => one.type === current.type)?.prompt);
  const written = text.trim() !== "";
  const target = targetOf(to, start);

  const send = async () => {
    if (busy || out || !target || useEventPanel.getState().drafts[key]?.busy) return;
    // Its buttons lock: the keyboard waits in the box, where a failure needs it.
    field()?.focus({ preventScroll: true });
    const chosen = to.mode === "session" || to.mode === "topic" ? to[to.mode]?.id : [start.agent, start.target];
    const what = JSON.stringify([to.mode, chosen, text]);
    const params = draft.last?.what === what ? draft.last.params : { request_id: newRequestId(), target, ...(text.trim() && { text }), ...eventsOf(content, draft.sent) };
    updateEvent(key, { text, busy: true, error: undefined, last: { what, params } });
    end();
    const given = (sent: Given, left: string) => {
      const shown = Object.values(useEventPanel.getState().open).includes(source);
      giveEvent(key, sent, { text: left });
      if (shown) onSent(live ? scoped(domain, sent.session) : sent.session);
    };
    try {
      const { session, input_id: receipt } = await deliver(domain, plugin, params, { ...start, to });
      if ("agent" in target) {
        madeWith(start.agent);
        rememberStart(domain, start);
      }
      given({ session, receipt }, "");
    } catch (error) {
      const winner = winnerOf(error);
      if (winner) return given(winner, text);
      updateEvent(key, { busy: false, error, ...(!isUnanswered(error) && { last: undefined }) });
      typed();
      field()?.focus({ preventScroll: true });
    }
  };
  const mark = (as: "later" | "open" | "done") => {
    if (matter) moveShown(matter, as, { through: current.id, title: current.title, at: current.at, count: content.earlier + 1 });
    dismissEvent();
  };
  const failure = draft.error === undefined ? null : failureText(t, draft.error, "eventsUI.unsent");
  return (
    <div className="flex flex-col gap-1" {...held}>
      {progress && <WorkingLine work={progress} />}
      {(writing || written || busy) && (
        <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-center gap-tight disabled:opacity-40">
          <DestinationPicker domain={domain} value={to} offers={offers} topics={!enabled || enabled.includes(domain)} prompt={field} onChange={(next) => updateEvent(key, { to: next })} />
          {(to.mode === "new_session" || to.mode === "new_topic") && (
            <>
              <AgentPill agent={start.agent} agents={start.agents} onPick={start.setAgent} />
              <TargetChips
                deviceOnly={start.home}
                snap={start.snap}
                target={start.target}
                locked={start.locked}
                prompt={field}
                onDevice={(device) => {
                  start.setTarget(deviceTarget(start.snap, device));
                  start.setAgent(startAgent(device, start.agent));
                }}
                onTarget={start.setTarget}
              />
            </>
          )}
        </fieldset>
      )}
      <CardFailure failure={failure && (isUnanswered(draft.error) ? { ...failure, message: t("eventsUI.unconfirmed") } : failure)} />
      <CardBox
        box={box}
        label={t("eventsUI.caption")}
        value={text}
        locked={busy}
        onClick={begin}
        onChange={(value) => {
          typed();
          updateEvent(key, { text: value });
        }}
        // With nothing written it only turns to writing: two Returns in a row hand nothing over.
        onReturn={() => (written ? runDetached("events.deliver", send()) : begin())}
        leave={leave}
      >
        {writing || written || busy ? (
          <Button tone="primary" disabled={busy || out || !target} onClick={() => runDetached("events.deliver", send())}>
            {t("detail.send")}
          </Button>
        ) : (
          matter && (
            <>
              <Button disabled={out} onClick={() => mark(matter.state === "later" ? "open" : "later")}>
                {t(matter.state === "later" ? "inbox.back" : "inbox.later")}
              </Button>
              <Button disabled={out} onClick={() => mark("done")}>
                {t("eventsUI.done")}
              </Button>
            </>
          )
        )}
      </CardBox>
    </div>
  );
}
