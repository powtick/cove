import type { Cursor } from "@agent-bridge/protocol";

const PREFIX = { "session/rewind": "rw", "session/fork": "fk" };

/** Bind a confirmation to the action, the full timeline cursor and the target turn. */
export function previewToken(method: keyof typeof PREFIX, cursor: Cursor, turn = ""): string {
  return `${PREFIX[method]}.${cursor.epoch}.${cursor.seq}.${turn}`;
}

/** For fixture replay only. The event number can shift, but the method, epoch and target must agree. */
export function previewTargetKey(method: keyof typeof PREFIX, token: string): string | undefined {
  const parts = /^([^.]+)\.(\d+)\.\d+\.(.*)$/.exec(token);
  if (parts && parts[1] === PREFIX[method]) return `${parts[2]}.${parts[3]}`;
}
