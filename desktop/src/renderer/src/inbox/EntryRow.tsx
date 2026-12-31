import { CalendarClock, Check, Clock, Undo2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useT } from "../i18n";
import { AgentMark } from "../marks/AgentMark";
import { besideOf } from "../panes";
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
  const active = useInbox((s) => s.approval?.id === entry.id);
  const onSession = useStore((s) => entry.session !== undefined && besideOf(s)?.id === entry.session);
  const on = entry.card === "plugin" ? active : onSession;
  const text = entryText(strings, entry);
  const title = entry.task === undefined && session ? sessionTitle(session, t) : entry.title;
  const agent = session?.agent ?? entry.agent;
  return (
    <li className="inbox-row" data-entry={entry.id} data-seen={entry.seen ? "" : undefined} data-inside={inside ? "" : undefined} data-on={on ? "" : undefined} data-moved={moved ? "" : undefined}>
      <button
        type="button"
        data-row=""
        disabled={moved}
        aria-label={t("nav.labelWith", { name: title, state: text })}
        aria-current={on ? "true" : undefined}
        onClick={() => openEntry(entry)}
        className="absolute inset-0 outline-none focus-visible:inset-ring focus-visible:inset-ring-ring"
      />
      <span className="inbox-mark">{agent ? <AgentMark agent={agent} attention={entry.seen || moved ? "idle" : "done"} /> : <Icon icon={CalendarClock} className="text-text2" />}</span>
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
