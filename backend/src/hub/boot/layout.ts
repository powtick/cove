// Where everything lives in the hub's data directory (docs/architecture/storage.md, deployment.md “Deploying and moving the hub”).
// Moving the directory to another device moves the hub: its id, its key (so the fingerprint clients pinned), the
// keys that protect secrets, and the attachments.
import { join } from "node:path";

import { APNS_KEY_FILE } from "../../platform/apns-key.js";
import type { DataDirLayout } from "../backup/sources.js";

export interface HubPaths {
  readonly root: string;
  /** Start-up configuration (listen address, addresses, `database_url`). */
  readonly config: string;
  /** Host interfaces across Docker restarts, never moved in a backup. */
  readonly hostAddresses: string;
  /** The hub's id, one line. */
  readonly hubId: string;
  /** The self-signed certificate (PEM) and its private key (PEM, mode 600). */
  readonly cert: string;
  readonly key: string;
  /** Encrypts third-party keys in the database (mode 600). */
  readonly masterKey: string;
  /** Encrypts the key bundle of every backup (mode 600, never backed up). */
  readonly recoveryKey: string;
  /** Attachments, stored by content. */
  readonly files: string;
  /** APNs signing key. */
  readonly apns: string;
  /** Installed plugins, plugin libraries and their pictures. */
  readonly plugins: string;
  /** Default place for backups (the `backup.path` domain setting starts here). */
  readonly backups: string;
  /** Launcher-managed executables and the trial/ candidate. */
  readonly bin: string;
  /** Imported, signed release files by version and platform. */
  readonly releases: string;
  readonly releaseToken: string;
  /** `cove hub …` on this device talks to the running hub here (mode 600). */
  readonly adminSocket: string;
}

export function hubPaths(root: string): HubPaths {
  return {
    root,
    config: join(root, "config.json"),
    hostAddresses: join(root, "host-addresses.json"),
    hubId: join(root, "hub-id"),
    cert: join(root, "cert.pem"),
    key: join(root, "key.pem"),
    masterKey: join(root, "master.key"),
    recoveryKey: join(root, "recovery.key"),
    files: join(root, "files"),
    apns: join(root, "apns"),
    plugins: join(root, "plugins"),
    backups: join(root, "backups"),
    bin: join(root, "bin"),
    releases: join(root, "releases"),
    releaseToken: join(root, "release-token.json"),
    adminSocket: join(root, "admin.sock"),
  };
}

/** What a backup takes from the data directory: the plain files as they are, the secrets into the key bundle. */
export function backupLayout(paths: HubPaths): DataDirLayout {
  return {
    config: paths.config,
    plain: { "hub-id": paths.hubId, "cert.pem": paths.cert },
    // A library's archive is left out: the hub downloads it again when it needs it.
    trees: [
      { from: paths.files, into: "files" },
      ...["installed", "icons"].map((name) => ({ from: join(paths.plugins, name), into: `plugins/${name}` })),
      { from: join(paths.plugins, "data"), into: "plugins/data", changing: true },
    ],
    secrets: { "key.pem": paths.key, "master.key": paths.masterKey, "apns.p8": join(paths.apns, APNS_KEY_FILE) },
    recoveryKey: paths.recoveryKey,
  };
}
