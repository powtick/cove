// What the gateway reads before it dispatches (operations.md §1 step 2): the session a request is about — named in
// its params — and the device it names or that session runs on. There is one user, so nothing here decides who may
// see what; the lookups are for handlers and the audit entry.
import type { SqlRunner } from "../../platform/db.js";
import { getDevice } from "../db/repos/devices.js";
import { type SessionFactsRow, sessionFacts } from "../db/repos/sessions.js";
import { workspaceDevice, worktreeDevice } from "../db/repos/workspaces.js";
import { type Params, stringOf } from "./frames.js";

export interface Looked {
  /** The session the request is about, when it names one that exists. */
  readonly session?: SessionFactsRow;
  /** The device the request is about, when it resolves to one. */
  readonly device?: string;
  /** That device's platform, when the device row exists. */
  readonly devicePlatform?: string;
}

/** The device a request names: `device`, or where its workspace or worktree is, or where its session runs. */
async function deviceOf(db: SqlRunner, params: Params | undefined, session: SessionFactsRow | undefined): Promise<string | undefined> {
  const named = stringOf(params, "device");
  if (named !== undefined) return named;
  const workspace = stringOf(params, "workspace");
  if (workspace !== undefined) return workspaceDevice(db, workspace);
  const worktree = stringOf(params, "worktree");
  if (worktree !== undefined) return worktreeDevice(db, worktree);
  return session?.device;
}

export async function lookUp(db: SqlRunner, params: Params | undefined): Promise<Looked> {
  const sessionId = stringOf(params, "session");
  const session = sessionId === undefined ? undefined : await sessionFacts(db, sessionId);
  const device = await deviceOf(db, params, session);
  const devicePlatform = device === undefined ? undefined : (await getDevice(db, device))?.platform;
  return {
    ...(session === undefined ? {} : { session }),
    ...(device === undefined ? {} : { device }),
    ...(devicePlatform === undefined ? {} : { devicePlatform }),
  };
}
