#!/usr/bin/env bun
// `cove`: single entrypoint for every role (`cove hub`, `cove node`, `cove exec`, and thin CLI subcommands).
import notices from "../../THIRD_PARTY_NOTICES.md" with { type: "text" };
import { runSessionHook } from "./cli/hook-entry.js";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const [command, ...rest] = argv;
  if (command === "hook") {
    await runSessionHook(rest);
    return 0;
  }
  if (command === "notices") {
    process.stdout.write(notices);
    return 0;
  }
  const { BUILD_VERSION: VERSION } = await import("./shared/build.js");

  if (command === "version" || command === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const { readProcessEnv } = await import("./shared/env.js");
  const { resolveSelfLaunch } = await import("./platform/process.js");
  const env = readProcessEnv();
  if (command === "hub" && (rest[0] !== "upgrade" || rest.length === 1 || rest.includes("--bundle") || rest[1]?.startsWith("--"))) {
    const { runHubCommand } = await import("./hub/boot/command.js");
    const { runNodeCommand } = await import("./node/cli.js");
    const self = resolveSelfLaunch();
    const stopRequested = new Promise<void>((resolve) => {
      if (process.send) process.once("disconnect", () => resolve());
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    });
    const { hub } = env;
    const code = await runHubCommand(
      rest,
      {
        home: env.home,
        dataDir: hub.dataDir,
        nodeDir: env.nodeDir,
        values: { modules: hub.modules, listen: hub.listen, addrs: hub.addrs, lan_addr: hub.lan_addr, relay_addr: hub.relay_addr, database_url: hub.databaseUrl },
        install: env.install,
        inherited: env.inheritedEnv,
      },
      {
        version: VERSION,
        self: [self.selfBin, ...self.selfPrefixArgs],
        out: (line) => process.stdout.write(line),
        err: (line) => process.stderr.write(line),
        isTTY: Boolean(process.stdout.isTTY),
        stopRequested,
        joinLocal: async ({ addr, fingerprint, token, nodeDir }) =>
          (await runNodeCommand(
            ["join", "--token-stdin", "--hub", addr, "--fp", fingerprint],
            { nodeDir, homeDir: env.home, install: "direct" },
            {
              ...self,
              nodeVersion: VERSION,
              isStdinTTY: false,
              readStdin: async () => token,
              // Setup itself reports enrollment, including in --json mode.
              writeOut: () => undefined,
              writeErr: () => undefined,
            },
          )) === 0,
      },
    );
    // The launcher's IPC channel otherwise keeps a stopped worker alive.
    if (process.connected) process.disconnect?.();
    return code;
  }
  if (command === "mcp") {
    const { runMcp } = await import("./cli/mcp-entry.js");
    return runMcp({ nodeDir: env.nodeDir, sessionId: env.sessionId, version: VERSION });
  }
  if (command === "exec") {
    const { runExecCommand } = await import("./cli/exec.js");
    return runExecCommand(rest, env.inheritedEnv);
  }
  if (command === "node") {
    const { runNodeCommand } = await import("./node/cli.js");
    const { fetchPublicText } = await import("./platform/http.js");
    const { selfBin, selfPrefixArgs } = resolveSelfLaunch();
    return runNodeCommand(
      rest,
      {
        nodeDir: env.nodeDir,
        homeDir: env.home,
        ...(env.hub.dataDir === undefined ? {} : { hubDataDir: env.hub.dataDir }),
        ...(env.joinToken === undefined ? {} : { joinToken: env.joinToken }),
        ...(env.install === undefined ? {} : { install: env.install }),
      },
      { nodeVersion: VERSION, selfBin, selfPrefixArgs, baseEnv: env.inheritedEnv, runtimeOverrides: { fetchText: fetchPublicText }, isStdinTTY: Boolean(process.stdin.isTTY) },
    );
  }

  const { defaultCoveBinary } = await import("./platform/process.js");
  const { commandWord } = await import("./shared/shell-word.js");
  const self = resolveSelfLaunch();
  const { runThinCli } = await import("./cli/index.js");
  return runThinCli(argv, {
    executable: commandWord(self.selfPrefixArgs.length ? defaultCoveBinary(env.home) : self.selfBin, process.platform),
    nodeDir: env.nodeDir,
    ...(env.sessionId === undefined ? {} : { sessionId: env.sessionId }),
    isTTY: Boolean(process.stdout.isTTY),
    inheritedEnv: env.inheritedEnv,
  });
}

// Let pending stdout and stderr writes finish, including responses larger than a pipe buffer.
process.exitCode = await main();
