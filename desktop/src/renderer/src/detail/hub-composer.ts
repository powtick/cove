import { runDetached } from "../../../shared/detached";
import { outbox } from "../data/live";
import type { ModelChange } from "../data/model-menu";
import { type Outgoing, submitOutgoing } from "../data/outbox";
import type { SessionCaps } from "../data/timeline";
import { unscoped } from "../data/view";
import "./outbox-grace";
import { attached, type Picked } from "./drafts";

const SLASH_CMD_RE = /^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/;

/**
 * Sends what was written (data/outbox.ts): it shows at once and goes once. With the hub in its grace it
 * waits for the link; refused, it stays as an unsent bubble (states.md §1). A delivery that cannot be
 * confirmed is never sent again by itself.
 */
export function hubSubmit(id: string, caps: SessionCaps | undefined, queued: boolean, change?: ModelChange) {
  return (text: string, files: Picked[]) => {
    const trimmed = text.trim();
    if (!outbox || !unscoped(id) || (!trimmed && files.length === 0)) return;

    const cmd = files.length === 0 && caps?.commands ? SLASH_CMD_RE.exec(trimmed) : null;
    const o: Outgoing = {
      id: crypto.randomUUID(),
      text: trimmed,
      files,
      queued,
      ...(change && !cmd ? { switching: { ...change, text, files: (attached.get(id) ?? []).filter((f) => !f.tooBig) } } : {}),
      ...(cmd?.[1] ? { command: { name: cmd[1], ...(cmd[2] ? { args: cmd[2] } : {}) } } : {}),
      whenBusy: caps?.queue ? "queue" : "reject",
      ...(caps ? { caps } : {}),
      at: new Date().toISOString(),
    };
    runDetached("session.submit", submitOutgoing(outbox, id, o));
  };
}
