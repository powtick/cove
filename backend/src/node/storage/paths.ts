// Canonical local file layout for a Cove node (`~/.cove/node/`, docs/architecture/storage.md).
import { join } from "node:path";
import { cliSocketPath } from "../../shared/node-socket.js";

export interface NodePaths {
  readonly root: string;
  readonly identityFile: string;
  readonly runFile: string;
  readonly outboxDir: string;
  readonly terminalsFile: string;
  readonly reposFile: string;
  readonly requestsFile: string;
  readonly updatePendingFile: string;
  readonly stagedDir: string;
  readonly launchDir: string;
  readonly cliSocketFile: string;
  stagedSessionDir(session: string): string;
  launchSettingsFile(session: string): string;
  launchCatalogFile(session: string): string;
  launchEnvFile(session: string): string;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/** Rejects path traversal or control characters in a single filename segment (session id, ref, ...). */
export function assertSafeSegment(segment: string, label: string): string {
  if (segment.length === 0 || segment === "." || segment === ".." || !SAFE_SEGMENT_RE.test(segment)) {
    throw new Error(`unsafe ${label}: ${JSON.stringify(segment)}`);
  }
  return segment;
}

export function createNodePaths(root: string): NodePaths {
  const stagedDir = join(root, "staged");
  const launchDir = join(root, "launch");
  return {
    root,
    identityFile: join(root, "identity.json"),
    runFile: join(root, "run.json"),
    outboxDir: join(root, "outbox"),
    terminalsFile: join(root, "terminals.json"),
    reposFile: join(root, "repos.json"),
    requestsFile: join(root, "requests.json"),
    updatePendingFile: join(root, "update-pending.json"),
    stagedDir,
    launchDir,
    cliSocketFile: cliSocketPath(root),
    stagedSessionDir(session) {
      return join(stagedDir, assertSafeSegment(session, "session"));
    },
    launchSettingsFile(session) {
      return join(launchDir, `${assertSafeSegment(session, "session")}.json`);
    },
    launchCatalogFile(session) {
      return join(launchDir, `${assertSafeSegment(session, "session")}.models.json`);
    },
    launchEnvFile(session) {
      return join(launchDir, `${assertSafeSegment(session, "session")}.env.json`);
    },
  };
}
