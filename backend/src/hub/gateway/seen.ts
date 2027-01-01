// What follows from the person having looked at something: its notifications and what it ended with in the inbox go, its other entries look like it.
import type { OpDeps } from "./ops.js";

type Told = Pick<OpDeps, "push" | "inbox">;

export async function sessionSeen({ push, inbox }: Told, { session, through }: { readonly session: string; readonly through: string }): Promise<void> {
  await push?.seen(session, through);
  await inbox?.looked({ session });
}

export async function taskSeen({ push, inbox }: Told, task: string): Promise<void> {
  await push?.taskSeen(task);
  await inbox?.looked({ task });
}
