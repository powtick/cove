// Builds the herdr-core host for a node run: the endpoint from the environment, the macOS LaunchAgent
// or `hc server start` elsewhere, and the platform-aware program names.
import { existsSync, readFileSync } from "node:fs";
import type { Scheduler } from "../../../platform/clock.js";
import type { CommandRunner } from "../../../platform/process.js";
import { createBunByteStreamDialer } from "../../../platform/socket.js";
import type { Logger } from "../../../shared/log.js";
import { HerdrCoreTerminalHost } from "./adapter.js";
import { herdrCoreSocketPath, herdrCoreStartCommand } from "./endpoint.js";

export interface HerdrCoreHostSetup {
  readonly homeDir: string;
  readonly baseEnv?: Readonly<Record<string, string>>;
  readonly platform: NodeJS.Platform;
  readonly scheduler: Scheduler;
  readonly runner: CommandRunner;
  readonly log: Logger;
}

export function createHerdrCoreHost(options: HerdrCoreHostSetup): HerdrCoreTerminalHost {
  const env = options.baseEnv ?? {};
  const uid = process.getuid?.() ?? 0;
  const startCommand = herdrCoreStartCommand({ platform: options.platform, env, exists: existsSync });
  return new HerdrCoreTerminalHost({
    socketPath: herdrCoreSocketPath({
      env,
      home: options.homeDir,
      uid,
      platform: options.platform,
      dirExists: existsSync,
      readFile: (path) => {
        try {
          return readFileSync(path, "utf8");
        } catch {
          return undefined;
        }
      },
    }),
    dialer: createBunByteStreamDialer(),
    scheduler: options.scheduler,
    runner: options.runner,
    platform: options.platform,
    ...(options.platform === "darwin" ? { launchd: { uid, homeDir: options.homeDir } } : {}),
    ...(startCommand === undefined ? {} : { startCommand }),
    log: options.log,
  });
}
