import type { Inbox } from "./service.js";

export function inboxJobHandlers(inbox: Inbox) {
  return { cleanup_inbox: () => inbox.cleanup() };
}
