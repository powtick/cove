import { CornerDownRight } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useStore as useZustand } from "zustand";
import { runDetached } from "../../../shared/detached";
import { NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { lookUp, peerOf, usePeers } from "../data/peers";
import { sessionOf, unscoped } from "../data/view";
import { useT } from "../i18n";
import { clockTime, type Session } from "../shared";
import { type Anchor, useStore } from "../store";
import type { Step, Turn } from "../transcript";
import { Icon } from "../ui/Icon";
import { AttachmentRows, Attachments, attachmentFiles } from "./Attachments";
import { EventAttachments } from "./EventAttachments";

/*
 * Other sessions in a conversation (components §6 Create, mail; flows §10): a letter another session's agent
 * sent, and the line for a session this one's agent created. The name opens that session (the sidebar's
 * current row follows it); Back (⌘[) comes back to this one, where it was being read. A session the window
 * has not listed (archived past the pages read) is asked for by its id; one the hub has none of goes unnamed.
 */

/** A session a conversation names: the window's own, else as the hub gave it (data/peers.ts), asked for once its domain is connected. */
function usePeerSession(id: string): Session | undefined {
  const listed = useStore((s) => s.snap.sessions.find((x) => x.id === id) ?? s.snap.archived.find((x) => x.id === id));
  const peer = usePeers((s) => (listed ? undefined : peerOf(s, id)));
  const ready = useZustand(live?.store ?? NO_HUB, (hub) => hub.domains[unscoped(id)?.hub ?? ""]?.ready === true);
  useEffect(() => {
    if (!listed && !peer && ready && live) runDetached("peers.lookup", lookUp(live, id));
  }, [listed, peer, ready, id]);
  return useMemo(() => {
    const key = unscoped(id);
    if (listed || !peer || !key || !live) return listed;
    const domain = live.store.getState().domains[key.hub];
    return sessionOf(key.hub, peer, Object.values(domain?.data.workspaces ?? {}), domain?.data.devices[peer.device]?.platform, domain?.data.topics);
  }, [listed, peer, id]);
}

/** Where the row clicked sits in the conversation's view: Back puts it there again (store.ts `jump`). */
function anchorOf(target: Element): Anchor | null {
  const row = target.closest<HTMLElement>("[data-anchor]");
  const view = target.closest<HTMLElement>('[data-scroll="conversation"]');
  if (!row?.dataset.anchor || !view) return null;
  return { key: row.dataset.anchor, top: row.getBoundingClientRect().top - view.getBoundingClientRect().top };
}

/** A session's name that opens it. */
function PeerName({ session, className }: { session: Session; className: string }) {
  const jump = useStore((s) => s.jump);
  return (
    <button type="button" data-peer={session.id} onClick={(e) => jump(session.id, anchorOf(e.currentTarget))} className={`rounded-item outline-none focus-visible:underline ${className}`}>
      {session.title}
    </button>
  );
}

/** A message another session's agent sent with `cove send` (components §6 mail): “↳ name time”, the text indented in `chat` `prose`. */
export function Letter({ turn, anchor }: { turn: Turn; anchor: string }) {
  const zone = useStore((s) => s.snap.time_zone);
  const from = usePeerSession(turn.from.kind === "letter" ? turn.from.session : "");
  return (
    <div className="flex flex-col gap-tight" data-anchor={anchor} data-letter="">
      <div className="flex items-center gap-tight text-caption text-text3">
        <Icon icon={CornerDownRight} className="size-icon-sm shrink-0" />
        {from && <PeerName session={from} className="min-w-0 truncate text-text2 hover:text-text" />}
        <span className="shrink-0">{clockTime(turn.from.at, zone)}</span>
      </div>
      {turn.attachments?.some((a) => a.image) && (
        <div className="ml-1 border-l border-hair pl-2">
          <Attachments items={turn.attachments} incoming />
        </div>
      )}
      <div className="ml-1 border-l border-hair pl-2 text-chat wrap-anywhere whitespace-pre-wrap text-prose select-text">
        {turn.events && <EventAttachments events={turn.events} />}
        {turn.text}
      </div>
      {turn.attachments && attachmentFiles(turn.attachments).length > 0 && (
        <div className="ml-1 flex flex-col border-l border-hair pl-2">
          <AttachmentRows items={turn.attachments} incoming />
        </div>
      )}
    </div>
  );
}

/** A session this one's agent created (components §6 Create): “↳ Create name · agent · device” among the tool lines, the name opens it. */
export function CreateLine({ step }: { step: Step }) {
  const t = useT();
  const made = usePeerSession(step.session ?? "");
  const device = useStore((s) => s.snap.machines.find((m) => m.id === made?.machine)?.name ?? "");
  if (!made) return null;
  const [before, after] = t("detail.created", { title: "\u0000", agent: t(`agent.${made.agent}`), device }).split("\u0000");
  return (
    <div className="flex h-row items-center gap-1 text-base text-text2" data-anchor={`create:${made.id}`} data-created={made.id}>
      <Icon icon={CornerDownRight} className="shrink-0 text-text3" />
      <span className="min-w-0 truncate">
        {before}
        <PeerName session={made} className="text-text" />
        {after}
      </span>
    </div>
  );
}
