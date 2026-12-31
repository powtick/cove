import { type InputPart, inputText, type PendingInput } from "@agent-bridge/protocol";
import { letterText } from "@cove/backend/ops";
import { create } from "zustand";
import type { UploadedFile } from "../../../shared/bridge";
import type { Attachment } from "../conversation";
import { deliveryPreview } from "../data/event-delivery";
import { scoped, unscoped } from "../data/view";
import type { Agent, Target } from "../shared";

// What is being written but not sent yet: kept per session (and per domain for the new-session page) while
// the app runs, so leaving a session and coming back finds the text and the files as they were.

/** Drafts are kept per session (and per domain for the new-session page, `newDraftKey`) while the app runs. */
export const drafts = new Map<string, string>();

/** The new-session page's draft in a domain: under the domain's prefix, so it goes with the domain (`dropDrafts`). */
export const newDraftKey = (hubId: string): string => scoped(hubId, "new");

/** The scoped session prefix also clears each agent's unsent text on sign-out. */
export const agentDraftKey = (session: string, agent: string): string => scoped(session, JSON.stringify(["agent", agent]));

/** Where the new-session page was and with which agent, per draft, for when it is left with something written. */
export const keptPlaces = new Map<string, { target: Target; agent: Agent }>();

/** An attachment picked in a box: over the domain's limit it stays in the box, marked, and is not sent. */
export interface Picked extends Attachment {
  tooBig?: boolean;
  /** Acknowledged upload bytes, or a retryable failure. Absent once the attachment is ready. */
  upload?: number | "failed";
  staged?: UploadedFile;
  /** Original File handle for main-process upload via `/files/uploads`. */
  file?: File;
  /** User override to send an image as a plain file (`attachment` part instead of `image` part). */
  asFile?: boolean;
  /** Already uploaded, kept when a queued input is withdrawn. */
  part?: Extract<InputPart, { type: "image" | "attachment" }>;
}

/** Picked attachments, kept with the draft. */
export const attached = new Map<string, Picked[]>();
const listeners = new Set<() => void>();

export function watchAttachments(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setAttachments(key: string, files: Picked[]) {
  if (files.length) attached.set(key, files);
  else attached.delete(key);
  for (const listener of listeners) listener();
}

/** Most attachments one message carries (components §7, fallback when hub constants are unavailable). */
export const MAX_FILES = 10;

/** The endpoints and direction of the text selection in each draft. */
export const draftSelections = new Map<string, { start: number; end: number; direction: "forward" | "backward" | "none" }>();

/** Text just put back at the front of a draft: the box selects it when it next mounts. */
export const selectOnMount = new Map<string, number>();

/**
 * Puts a message back into a session's box (a withdrawn queued message, the turn a rewind took back):
 * at the front, selected, with whatever was being written after it (components §7).
 */
export function putBack(key: string, text: string, files: Picked[] = []) {
  const draft = drafts.get(key);
  drafts.set(key, [text, draft].filter(Boolean).join("\n"));
  if (files.length > 0) setAttachments(key, [...files, ...(attached.get(key) ?? [])]);
  selectOnMount.set(key, text.length);
}

function dropFiles(key: string) {
  for (const f of attached.get(key) ?? []) if (f.url) URL.revokeObjectURL(f.url);
  setAttachments(key, []);
}

/** What is being written goes on in another domain: the text; the files are on the first one's hub. */
export function moveDraft(from: string, to: string) {
  const text = drafts.get(from);
  if (text) drafts.set(to, text);
  drafts.delete(from);
  dropFiles(from);
}

/** Drops what is being written in a domain (its cache was dropped: signed out for good, or left), new session too. */
export function dropDrafts(hubId: string) {
  const prefix = scoped(hubId, "");
  useRestoredDraft.setState((s) => Object.fromEntries(Object.entries(s).filter(([key]) => !key.startsWith(prefix))), true);
  for (const key of [...drafts.keys()]) if (key.startsWith(prefix)) drafts.delete(key);
  for (const key of [...keptPlaces.keys()]) if (key.startsWith(prefix)) keptPlaces.delete(key);
  for (const key of [...attached.keys()]) if (key.startsWith(prefix)) dropFiles(key);
  for (const key of draftSelections.keys()) if (key.startsWith(prefix)) draftSelections.delete(key);
  for (const key of [...selectOnMount.keys()]) if (key.startsWith(prefix)) selectOnMount.delete(key);
}

export const useRestoredDraft = create<Record<string, number>>(() => ({}));

/** Only the device that received the command result restores a draft, including keyboard interrupts. */
export function restoreInputs(key: string, rows: readonly PendingInput[]) {
  if (!rows.length) return;
  const text = rows
    .map((input) => deliveryPreview(input.ext) ?? letterText(inputText(input.parts), input.ext))
    .filter(Boolean)
    .join("\n");
  restoreDraft(
    key,
    text,
    rows.flatMap((input) => recalledFiles(key, input)),
  );
}

export function restoreDraft(key: string, text: string, files: Picked[]) {
  putBack(key, text, files);
  useRestoredDraft.setState((s) => ({ [key]: (s[key] ?? 0) + 1 }));
}

function recalledFiles(key: string, input: PendingInput): Picked[] {
  const hubId = unscoped(key)?.hub;
  return input.parts.flatMap((part): Picked[] =>
    hubId && (part.type === "image" || part.type === "attachment")
      ? [
          {
            name: part.name ?? part.ref,
            size: 0,
            image: part.type === "image" || part.mime?.startsWith("image/") === true,
            asFile: part.type === "attachment",
            ...(part.mime ? { mime: part.mime } : {}),
            ref: part.ref,
            hubId,
            part,
          },
        ]
      : [],
  );
}
