// Live hub adapter for non-blocking async replies (kept separate so `async-replies.ts` stays DOM-free and testable).

import { type SendAsyncReplyArgs, submitAsyncReply } from "./async-replies";
import { live } from "./live";
import { sendPrompt, steerPrompt } from "./session-actions";

export function sendAsyncReply(args: Omit<SendAsyncReplyArgs, "send">): Promise<boolean> {
  return submitAsyncReply({
    ...args,
    send: async ({ parts, ext, steer, whenBusy }) => {
      if (!live) return { state: args.working ? "queued" : "delivered" };
      if (steer) return steerPrompt(live, args.sessionId, parts, { ext });
      return sendPrompt(live, args.sessionId, parts, { whenBusy, ext });
    },
  });
}
