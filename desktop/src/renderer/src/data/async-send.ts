// Live hub adapter for non-blocking async replies (kept separate so `async-replies.ts` stays DOM-free and testable).

import { type SendAsyncReplyArgs, submitAsyncReply } from "./async-replies";
import { live } from "./live";
import { sendPrompt, steerPrompt } from "./session-actions";

export function sendAsyncReply(args: Omit<SendAsyncReplyArgs, "send">): Promise<boolean> {
  return submitAsyncReply({
    ...args,
    send: async ({ inputId, parts, ext, steer, whenBusy }) => {
      if (!live) return { input_id: inputId, state: args.working ? "queued" : "delivered", replayed: false, ext };
      if (steer) return steerPrompt(live, args.sessionId, parts, { inputId, ext });
      return sendPrompt(live, args.sessionId, parts, { inputId, whenBusy, ext });
    },
  });
}
