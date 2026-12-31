import { Check, Clock, Undo2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useEventPanel } from "../events/panel";
import { useT } from "../i18n";
import { AgentMark, Logo } from "../marks/AgentMark";
import { Automation } from "../marks/automation";
import { besideOf } from "../panes";
import { PluginIcon } from "../plugins/Parts";
import { type Matter, matterSession, pastTime, STRINGS, sessionTitle } from "../shared";
import { useStore } from "../store";
import { Button } from "../ui/Form";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { openEntry } from "./open";
import { moveEntry, undo, useInbox } from "./store";
import { entryText } from "./text";

/**
 * One matter (inbox §3): whose it is, what it says, the session or automation it is about, and when. The whole row
 * opens it; Later and ✓ take the time's place under the pointer. Just moved (`moved`), it stays faded with Undo.
 */
export function EntryRow({ entry, moved, inside }: { entry: Matter; moved: boolean; inside: boolean }) {
  const t = useT();
  const when = useStore((s) => pastTime(entry.at, s.snap.now, s.snap.time_zone, t));
  const strings = useStore((s) => STRINGS[s.lang]);
  const session = useStore((s) => matterSession(s.snap, entry));
  const selectedEvent = useEventPanel((s) => s.source?.entry);
  const approval = useInbox((s) => s.approval?.id ?? selectedEvent);
  const onSession = useStore((s) => entry.session !== undefined && besideOf(s)?.id === entry.session);
  const on = approval !== undefined ? approval === entry.id : entry.card !== "plugin" && onSession;
  const text = entryText(strings, entry);
  const e = entry.event;
  const title = e ? eventSubtitle(e, t, entry.pluginName ?? "") : entry.task === undefined && session ? sessionTitle(session, t) : entry.title;
  const agent = session?.agent ?? entry.agent;
  const task = entry.task ?? session?.task;
  const owner = entry.pluginName ?? (task ? t("nav.tasks") : "");
  const identity = [owner, agent && t("agent." + agent)].filter(Boolean).join(", ");

  return (
    <li className="inbox-row" data-entry={entry.id} data-seen={entry.seen ? "" : undefined} data-inside={inside ? "" : undefined} data-on={on ? "" : undefined} data-moved={moved ? "" : undefined}>
      <button
        type="button"
        data-row=""
        disabled={moved}
        aria-label={[identity, t("nav.labelWith", { name: title, state: text })].filter(Boolean).join(", ")}
        aria-current={on ? "true" : undefined}
        onClick={() => openEntry(entry)}
        className="absolute inset-0 outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <InboxMark entry={entry} agent={agent} task={task} moved={moved} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`line-clamp-2 text-base wrap-anywhere ${moved ? "text-text3" : toneOf(entry)}`}>{text}</span>
        <span className={`truncate text-small ${moved ? "text-text3" : "text-text2"}`}>{title}</span>
      </span>
      {moved ? (
        <TakeBack id={entry.id} />
      ) : (
        <>
          <span className="inbox-time">{when}</span>
          <Actions entry={entry} />
        </>
      )}
    </li>
  );
}

/** What failed is red; what was looked at steps back. */
const toneOf = ({ kind, seen }: Matter): string => (kind === "error" ? "text-err" : seen ? "text-text2" : "text-text");

function Actions({ entry }: { entry: Matter }) {
  const t = useT();
  // Its hub is out of reach: nothing can be asked of it.
  const out = useStore((s) => s.snap.domains.find((d) => d.id === entry.domain)?.hub !== undefined);
  return (
    <span className="inbox-acts">
      {entry.state === "later" ? (
        <IconButton icon={Undo2} label={t("inbox.back")} disabled={out} onClick={() => moveEntry(entry, "open")} />
      ) : (
        <IconButton icon={Clock} label={t("inbox.later")} disabled={out} onClick={() => moveEntry(entry, "later")} />
      )}
      {!entry.waits && <IconButton icon={Check} label={t("inbox.done")} disabled={out} onClick={() => moveEntry(entry, "done")} />}
    </span>
  );
}

/** Undo, where the pressed button was: it keeps the focus that button had. */
function TakeBack({ id }: { id: string }) {
  const t = useT();
  const at = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) at.current?.querySelector("button")?.focus({ preventScroll: true });
  }, []);
  return (
    <span ref={at} className="relative shrink-0">
      <Button tone="ghost" onClick={() => undo(id)}>
        {t("inbox.undo")}
      </Button>
    </span>
  );
}

function InboxMark({ entry, agent, task, moved }: { entry: Matter; agent: Matter["agent"]; task: Matter["task"]; moved: boolean }) {
  const badge = entry.plugin && !entry.session ? undefined : agent;
  return (
    <span className="inbox-mark">
      {!entry.plugin && !task && agent ? (
        <AgentMark agent={agent} attention={entry.seen || moved ? "idle" : "done"} />
      ) : (
        <span className="inbox-owner" data-plugin-mark={entry.plugin} data-automation-mark={entry.plugin ? undefined : task}>
          <span className="inbox-ground">
            {entry.plugin ? (
              <PluginIcon domain={entry.domain} icon={entry.pluginIcon} />
            ) : (
              <span className="flex size-full items-center justify-center rounded-row bg-automation text-badge-ink">
                <Icon icon={Automation} />
              </span>
            )}
          </span>
          {badge && (
            <span data-agent-badge={badge}>
              <Logo agent={badge} mono />
            </span>
          )}
        </span>
      )}
    </span>
  );
}

function eventSubtitle(e: NonNullable<Matter["event"]>, t: ReturnType<typeof useT>, fallback: string) {
  return [e.test && t("plugins.test"), e.actor, e.source, e.count > 1 && t("eventsUI.count", { n: e.count })].filter(Boolean).join(" · ") || fallback;
}
