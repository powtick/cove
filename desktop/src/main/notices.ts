// The system notifications of every domain (design/components.md §13, api.md §4.4): what each domain's /notify
// says is up is what Notification Center shows. A `sync` closes what is gone and shows only what this computer
// has not shown before, even across a restart of the App (the ids shown are kept in userData); a replacement
// (`previous_id`) or an update of the same id comes silently; withdrawn ones close. Clicking one opens its
// session, on its card when it has one.

import type { Posted } from "@cove/backend/ops";
import * as z from "zod";
import { fill } from "../../../design/strings/format.js";
import { knownAgent } from "../shared/agents";
import type { LocalSendNotice, NoticeTarget } from "../shared/bridge";
import icons from "../shared/notice-icons.json";
import { failedText, firstSentence, type NoticeStrings, pendingText, runText } from "../shared/notice-text";
import type { ListFile } from "./domains";

/** A notification as the OS shows it. */
export interface OsNotice {
  /** The hub's id: Notification Center's identifier, so a later run can still remove it. */
  readonly id: string;
  /** The session: notifications of one session group together (`threadIdentifier`). */
  readonly group: string;
  readonly title: string;
  readonly body: string;
  /** The padded PNG as a data URL. The OS supplies the application icon separately. */
  readonly icon?: string;
  readonly silent: boolean;
}

/** The OS's notifications: Electron's Notification in the app, a stand-in in tests. */
export interface NoticeOs {
  /** Shows `notice`, replacing one with the same id; `open` runs when it is clicked. */
  show(notice: OsNotice, open: () => void): void;
  /** One still up from an earlier run: `open` runs when it is clicked. Nothing when there is none. */
  adopt(id: string, open: () => void): void;
  remove(id: string): void;
}

export interface NoticeBoardOptions {
  readonly os: NoticeOs;
  /** Where the ids shown are kept: userData/notices.json in the app. */
  readonly file: ListFile;
  readonly strings: () => NoticeStrings;
  readonly open: (target: NoticeTarget) => void;
}

const FileSchema = z.object({ version: z.literal(1), shown: z.record(z.string(), z.array(z.string())) });

function readShown(text: string | null): Map<string, Set<string>> {
  if (text === null) return new Map();
  try {
    const parsed = FileSchema.safeParse(JSON.parse(text));
    return parsed.success ? new Map(Object.entries(parsed.data.shown).map(([hubId, ids]) => [hubId, new Set(ids)])) : new Map();
  } catch {
    return new Map();
  }
}

/** Whether a hub push item is a background/subagent error that must never produce a failure alert. */
function isBackgroundError(item: Posted): boolean {
  return item.kind === "error" && item.background !== undefined;
}

/** Both sync and posted use the same text, including silent replacements of a completed turn. */
export function noticeText(item: Posted, strings: NoticeStrings): { title: string; body: string } {
  if (item.event) {
    const { plugin, type, count } = item.event;
    return { title: plugin, body: type ?? fill(strings.eventsUI.batch, { n: count }) };
  }
  const title = item.device ? fill(strings.notify.title, { session: item.title, machine: item.device }) : item.title;
  const preview = item.preview?.trim();
  if (item.task) return { title, body: preview || runText(strings, item.kind, item.task.reason) };
  if (item.kind === "done") return { title, body: preview ? firstSentence(preview) : strings.settings.notify.done };
  if (item.kind === "error") return { title, body: failedText(strings, item.request, preview) };
  return { title, body: pendingText(strings, item.interaction_kind, preview) };
}

export class NoticeBoard {
  readonly #o: NoticeBoardOptions;
  /** The ids each domain has on this computer. */
  readonly #shown: Map<string, Set<string>>;
  /** In-memory local send-failure notices raised by this client before bridge acceptance, by hub id. */
  readonly #local = new Map<string, Set<string>>();

  constructor(options: NoticeBoardOptions) {
    this.#o = options;
    this.#shown = readShown(options.file.read());
  }

  /** What `hubId`'s hub has up for this computer right now: the rest goes, and only the new ones show. */
  sync(hubId: string, items: readonly Posted[]): void {
    const visible = items.filter((item) => !isBackgroundError(item));
    const shown = this.#ids(hubId);
    const now = new Set(visible.map((i) => i.id));
    for (const id of shown) if (!now.has(id)) this.#o.os.remove(id);
    for (const item of visible) {
      if (shown.has(item.id)) this.#o.os.adopt(item.id, this.#opener(hubId, item));
      else this.#show(hubId, item, !item.sound);
    }
    this.#set(hubId, now);
  }

  posted(hubId: string, item: Posted): void {
    if (isBackgroundError(item)) return;
    const shown = this.#ids(hubId);
    const again = shown.has(item.id);
    if (item.previous_id !== undefined && item.previous_id !== item.id) {
      this.#o.os.remove(item.previous_id);
      shown.delete(item.previous_id);
    }
    // A replacement, or the same one with new text, never sounds (api.md §4.4).
    this.#show(hubId, item, again || item.previous_id !== undefined || !item.sound);
    shown.add(item.id);
    this.#set(hubId, shown);
  }

  /** Shows a local send-failure notification once per id; clicking opens its session. */
  showLocal(notice: LocalSendNotice): void {
    let ids = this.#local.get(notice.hub_id);
    if (ids?.has(notice.id)) return;
    if (!ids) {
      ids = new Set();
      this.#local.set(notice.hub_id, ids);
    }
    ids.add(notice.id);
    const strings = this.#o.strings();
    const title = notice.device ? fill(strings.notify.title, { session: notice.title, machine: notice.device }) : notice.title;
    const mark = knownAgent(notice.agent);
    this.#o.os.show({ id: notice.id, group: notice.session, title, body: notice.body, silent: !notice.sound, ...(mark && { icon: icons.marks[mark] }) }, () =>
      this.#o.open({ hub_id: notice.hub_id, session: notice.session }),
    );
  }

  /** Withdraws previously posted local send-failure notifications. */
  withdrawLocal(ids: readonly string[]): void {
    for (const id of ids) {
      for (const [hubId, set] of this.#local) {
        if (!set.delete(id)) continue;
        this.#o.os.remove(id);
        if (set.size === 0) this.#local.delete(hubId);
      }
    }
  }

  withdrawn(hubId: string, ids: readonly string[]): void {
    const shown = this.#ids(hubId);
    for (const id of ids) {
      if (!shown.delete(id)) continue;
      this.#o.os.remove(id);
    }
    this.#set(hubId, shown);
  }

  /** The domain left this App, or turned push off: every notification of it goes. */
  forget(hubId: string): void {
    const local = this.#local.get(hubId);
    if (local) {
      for (const id of local) this.#o.os.remove(id);
      this.#local.delete(hubId);
    }
    const shown = this.#shown.get(hubId);
    if (!shown) return;
    for (const id of shown) this.#o.os.remove(id);
    this.#shown.delete(hubId);
    this.#save();
  }

  #show(hubId: string, item: Posted, silent: boolean): void {
    const text = noticeText(item, this.#o.strings());
    const mark = knownAgent(item.agent);
    const icon = item.task ? icons.automations[mark ?? "plain"] : mark && icons.marks[mark];
    this.#o.os.show({ id: item.id, group: item.session, ...text, silent, ...(icon && { icon }) }, this.#opener(hubId, item));
  }

  #opener(hubId: string, item: Posted): () => void {
    const target: NoticeTarget = {
      hub_id: hubId,
      session: item.session,
      ...(item.event && { inbox: true, ...(item.event.entry && { approval: item.event.entry }) }),
      ...(item.interaction_kind === "plugin" && item.request && { approval: item.request }),
      ...(item.background?.root_agent ? { root_agent: item.background.root_agent } : {}),
      ...(item.interaction === undefined ? {} : { interaction: item.interaction }),
      ...(item.task === undefined ? {} : { task: item.task.id }),
    };
    return () => this.#o.open(target);
  }

  #ids(hubId: string): Set<string> {
    return new Set(this.#shown.get(hubId));
  }

  #set(hubId: string, ids: Set<string>): void {
    const before = this.#shown.get(hubId);
    if (before && before.size === ids.size && [...ids].every((id) => before.has(id))) return;
    if (ids.size === 0) this.#shown.delete(hubId);
    else this.#shown.set(hubId, ids);
    this.#save();
  }

  #save(): void {
    const shown = Object.fromEntries([...this.#shown].map(([hubId, ids]) => [hubId, [...ids]]));
    this.#o.file.write(`${JSON.stringify({ version: 1, shown })}\n`);
  }
}
