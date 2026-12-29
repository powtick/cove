// The inbox (docs/architecture/inbox.md §4). Requests are answered where they always are (`interaction/respond`,
// `session/prompt`): the entry goes by itself.
import * as z from "zod";

import { defineOp } from "./define.js";
import { Id, InboxEntrySchema, pageParams, Version, watchedPage } from "./types/index.js";

const own = { module: "inbox", callers: ["client"], milestone: "M9" } as const;
const mark = { params: z.object({ entry: Id, version: Version }), result: z.object({ entry: InboxEntrySchema }), ...own, audit: false } as const;

export const INBOX_OPS = {
  "inbox/list": defineOp({
    description: "What waits for the person, the newest first, put off or not.",
    params: z.object({ ...pageParams }),
    result: watchedPage(InboxEntrySchema),
    ...own,
    paged: true,
    topic: "inbox",
    audit: false,
  }),
  "inbox/done": defineOp({ description: "Ticks an entry off. One whose agent stands still until it is answered cannot be.", ...mark }),
  "inbox/later": defineOp({ description: "Puts an entry off. It comes back by itself when something new happens to it.", ...mark }),
  "inbox/restore": defineOp({ description: "Takes an entry back to the open ones, put off or ticked off.", ...mark }),
} as const;
