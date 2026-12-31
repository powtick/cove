// The module `plugins` put together, for the hub's start and its gateway.
import { readFile, stat } from "node:fs/promises";

import type { PluginEvent } from "../../../ops/index.js";
import type { SpawnChild } from "../../../platform/child.js";
import type { Scheduler } from "../../../platform/clock.js";
import type { SecretBox } from "../../../platform/crypto.js";
import type { SqlDatabase } from "../../../platform/db.js";
import type { CommandRunner } from "../../../platform/process.js";
import type { Clock } from "../../../shared/clock.js";
import { PLUGIN_PACKAGE_MAX_BYTES } from "../../../shared/constants.js";
import type { Logger } from "../../../shared/log.js";
import { getFile } from "../../db/repos/files.js";
import type { AttachmentStore } from "../../files/store.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { type ApprovalPorts, Approvals } from "./approvals.js";
import { Deliveries } from "./deliver.js";
import { PluginFiles } from "./files.js";
import { Libraries } from "./libraries.js";
import type { RepositoryHttp } from "./repository.js";
import { Plugins } from "./service.js";

/** What the module uses of the machine the hub runs on. */
export interface PluginMachine {
  /** The data directory's `plugins/`. */
  readonly root: string;
  readonly bun: string;
  readonly env: Readonly<Record<string, string>>;
  readonly runner: CommandRunner;
  readonly spawn: SpawnChild;
  readonly http: RepositoryHttp;
}

export interface PluginModule {
  readonly plugins: Plugins;
  readonly deliveries: Deliveries;
  readonly approvals: Approvals | undefined;
  readonly libraries: Libraries;
  readonly files: PluginFiles;
  /** An uploaded package's bytes. */
  readonly upload: (ref: string) => Promise<Outcome<Uint8Array>>;
  readonly changed: (plugins: readonly string[]) => void;
}

export interface PluginModuleDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly secretBox: SecretBox;
  readonly approval?: Pick<ApprovalPorts, "inboxChanged" | "announce" | "tell"> | undefined;
  readonly hubVersion: string;
  readonly attachments: AttachmentStore;
  readonly log: Logger;
  readonly changed: (plugins: readonly string[]) => void;
  readonly received: (event: PluginEvent) => void;
}

export function pluginModule(machine: PluginMachine, deps: PluginModuleDeps): PluginModule {
  const { db, clock, newId, hubVersion, attachments, changed } = deps;
  const files = new PluginFiles({ ...machine, newId });
  const plugins = new Plugins({ ...deps, files, spawn: machine.spawn });
  return {
    files,
    changed,
    plugins,
    deliveries: new Deliveries(deps),
    approvals: deps.approval && new Approvals({ ...deps, ...deps.approval }, plugins),
    libraries: new Libraries({ db, clock, newId, files, hubVersion, http: machine.http }),
    upload: async (ref) => {
      if ((await getFile(db, ref)) === undefined) return refuse("not_found");
      const path = attachments.pathOf(ref);
      if ((await stat(path)).size > PLUGIN_PACKAGE_MAX_BYTES) return refuse("attachment_too_large", { max_bytes: PLUGIN_PACKAGE_MAX_BYTES });
      return ok(new Uint8Array(await readFile(path)));
    },
  };
}
