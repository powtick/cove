#!/usr/bin/env bun
// CLI entrypoint for the development mock hub:
//   bun run mock-hub [--port <n>] [--host <addr>] [--scenario offline-node,backup-failed] [--cert-dir <dir>] [--http]
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MOCK_DEFAULTS } from "./seed.js";
import { startMockHub } from "./server.js";
import { SCENARIO_NAMES } from "./state.js";

function usage(): string {
  return [
    "Usage: bun run mock-hub [options]",
    "",
    "Options:",
    `  --port <n>          Port to listen on (default: ${MOCK_DEFAULTS.port})`,
    `  --host <addr>       Bind address (default: ${MOCK_DEFAULTS.host})`,
    "  --scenario <list>   Comma-separated scenarios:",
    `                      ${SCENARIO_NAMES.join(", ")}`,
    "  --cert-dir <path>   Reuse self-signed cert/key & issued credentials across restarts",
    "  --http              Disable TLS (plain HTTP/WS)",
    "  --api-min <n>       Minimum _cove API version advertised by /auth/info (default: 1)",
    "  --api-max <n>       Maximum _cove API version advertised by /auth/info (default: 1)",
    "  --min-desktop <v>   Minimum desktop client version (default: 0.1.0)",
    "  --min-ios <v>       Minimum iOS client version (default: 0.1.0)",
    "  -h, --help          Show this help",
    "",
    "Use the pairing link in the private file named at startup. The file is removed on exit.",
  ].join("\n");
}

function parseArgs(argv: readonly string[]) {
  const opts: {
    port?: number;
    host?: string;
    scenarios: string[];
    certDir?: string;
    tls: boolean;
    apiMin?: number;
    apiMax?: number;
    minDesktop?: string;
    minIos?: string;
  } = { scenarios: [], tls: true };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      process.stdout.write(`${usage()}\n`);
      process.exit(0);
    }
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${arg}`);
      return v;
    };
    switch (arg) {
      case "--port":
        opts.port = Number.parseInt(next(), 10);
        if (Number.isNaN(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error("invalid --port");
        break;
      case "--host":
        opts.host = next();
        break;
      case "--scenario":
        for (const s of next().split(",")) {
          const trimmed = s.trim();
          if (trimmed) opts.scenarios.push(trimmed);
        }
        break;
      case "--cert-dir":
        opts.certDir = next();
        break;
      case "--http":
        opts.tls = false;
        break;
      case "--api-min":
        opts.apiMin = Number.parseInt(next(), 10);
        if (Number.isNaN(opts.apiMin) || opts.apiMin < 1) throw new Error("invalid --api-min (integer >= 1)");
        break;
      case "--api-max":
        opts.apiMax = Number.parseInt(next(), 10);
        if (Number.isNaN(opts.apiMax) || opts.apiMax < 1) throw new Error("invalid --api-max (integer >= 1)");
        break;
      case "--min-desktop":
        opts.minDesktop = next();
        break;
      case "--min-ios":
        opts.minIos = next();
        break;
      default:
        throw new Error(`unknown option: ${arg}`);
    }
  }
  return opts;
}

const args = parseArgs(process.argv.slice(2));
const running = startMockHub({
  ...(args.port === undefined ? {} : { port: args.port }),
  ...(args.host === undefined ? {} : { host: args.host }),
  ...(args.certDir === undefined ? {} : { certDir: args.certDir }),
  ...(args.apiMin === undefined ? {} : { apiMin: args.apiMin }),
  ...(args.apiMax === undefined ? {} : { apiMax: args.apiMax }),
  ...(args.minDesktop === undefined ? {} : { minDesktop: args.minDesktop }),
  ...(args.minIos === undefined ? {} : { minIos: args.minIos }),
  tls: args.tls,
  scenarios: args.scenarios,
});

const pairingCode = [...running.hub.state.pairingCodes.values()].find((c) => !c.used)?.code ?? MOCK_DEFAULTS.pairingCode;
const privateDir = mkdtempSync(join(tmpdir(), "cove-mock-hub-"));
process.once("exit", () => rmSync(privateDir, { recursive: true, force: true }));
const credentials = join(privateDir, "pairing.json");
writeFileSync(credentials, `${JSON.stringify({ connect: running.connectLink, pairing_code: pairingCode, dev_token: MOCK_DEFAULTS.defaultToken }, null, 2)}\n`, { flag: "wx", mode: 0o600 });

const lines = [
  "cove mock-hub listening",
  `  url:          ${running.url}`,
  `  abp:          ${running.wsUrl}`,
  `  notify:       ${running.url}/notify`,
  `  hub_id:       ${running.hub.state.domain.hub_id}`,
  `  fingerprint:  ${running.fingerprint}`,
  ...(running.pinnedPubKey ? [`  pinnedpubkey: ${running.pinnedPubKey}`] : []),
  `  api:          ${running.hub.state.apiRange.min}..${running.hub.state.apiRange.max}`,
  `  scenarios:    ${[...running.hub.state.scenarios].join(", ") || "default"}`,
  `  credentials:  ${credentials}`,
];

const shutdown = async () => {
  await running.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdout.write(`${lines.join("\n")}\n`);
