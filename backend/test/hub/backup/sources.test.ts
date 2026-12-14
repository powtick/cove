import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { encodeRecoveryKey, randomRecoveryKey } from "../../../src/hub/backup/key-bundle.js";
import { BackupError } from "../../../src/hub/backup/service.js";
import { configWithoutPassword, DATABASE_PASSWORD_ENTRY, DataDirSources, splitPassword } from "../../../src/hub/backup/sources.js";
import type { CommandOptions, CommandResult, CommandRunner } from "../../../src/platform/process.js";

const URL_WITH_PASSWORD = "postgres://cove:s%40cret@db:5432/cove";
let dir: string;

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: CommandOptions | undefined;
}

function runner(result: CommandResult): { runner: CommandRunner; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    runner: {
      exec: async (program, args, options) => {
        calls.push({ program, args, options });
        return result;
      },
    },
  };
}

function sources(run: CommandRunner, databaseUrl = URL_WITH_PASSWORD): DataDirSources {
  return new DataDirSources({
    layout: {
      config: join(dir, "config.json"),
      plain: { "hub.json": join(dir, "hub.json"), "tls/cert.pem": join(dir, "cert.pem") },
      trees: [{ from: join(dir, "files"), into: "files" }],
      secrets: { "tls/key.pem": join(dir, "key.pem"), "master.key": join(dir, "master.key"), "apns/key.p8": join(dir, "apns.p8") },
      recoveryKey: join(dir, "recovery.key"),
    },
    databaseUrl,
    runner: run,
    env: { PATH: "/usr/bin" },
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "cove-backup-sources-"));
  await writeFile(join(dir, "config.json"), JSON.stringify({ listen: "0.0.0.0:47600", database_url: URL_WITH_PASSWORD }));
  await writeFile(join(dir, "hub.json"), '{"hub_id":"hub-1"}');
  await writeFile(join(dir, "cert.pem"), "CERT");
  await writeFile(join(dir, "key.pem"), "KEY");
  await writeFile(join(dir, "master.key"), "MASTER");
  await writeFile(join(dir, "recovery.key"), encodeRecoveryKey(randomRecoveryKey(new Uint8Array(32).fill(5))));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the database password", () => {
  test("is taken out of the URL, decoded", () => {
    expect(splitPassword(URL_WITH_PASSWORD)).toEqual({ url: "postgres://cove@db:5432/cove", password: "s@cret" });
    expect(splitPassword("postgres:///cove?host=/run/postgresql")).toEqual({ url: "postgres:///cove?host=/run/postgresql", password: undefined });
  });

  test("is not in the backed-up config.json", () => {
    const config = JSON.parse(new TextDecoder().decode(configWithoutPassword(new TextEncoder().encode(JSON.stringify({ a: 1, database_url: URL_WITH_PASSWORD })))));
    expect(config).toEqual({ a: 1, database_url: "postgres://cove@db:5432/cove" });
  });
});

describe("DataDirSources", () => {
  test("pg_dump gets an argv, the password in PGPASSWORD, never on the command line", async () => {
    const fake = runner({ exitCode: 0, stdout: "", stderr: "" });
    await sources(fake.runner).dumpDatabase("/backups/b1/db.dump");
    expect(fake.calls).toEqual([
      {
        program: "pg_dump",
        args: ["--format=custom", "--no-password", "--file", "/backups/b1/db.dump", "--dbname", "postgres://cove@db:5432/cove"],
        options: { env: { PATH: "/usr/bin", PGPASSWORD: "s@cret" } },
      },
    ]);
  });

  test("pg_dump missing, failing, or out of disk", async () => {
    const reasons = async (result: CommandResult) => {
      try {
        await sources(runner(result).runner).dumpDatabase("/x");
        return "ok";
      } catch (error) {
        return error instanceof BackupError ? error.errorName : "other";
      }
    };
    expect(await reasons({ exitCode: 127, stdout: "", stderr: "", notFound: true })).toBe("pg_dump_missing");
    expect(await reasons({ exitCode: 1, stdout: "", stderr: "pg_dump: error: connection failed" })).toBe("pg_dump_failed");
    expect(await reasons({ exitCode: 1, stdout: "", stderr: "pg_dump: error: could not write: No space left on device" })).toBe("disk_full");
  });

  test("plain files and secrets: what is there, the password from the URL with the secrets", async () => {
    const s = sources(runner({ exitCode: 0, stdout: "", stderr: "" }).runner);
    const plain = await s.plainFiles();
    expect(Object.keys(plain).sort()).toEqual(["config.json", "hub.json", "tls/cert.pem"]);
    expect(new TextDecoder().decode(plain["config.json"])).not.toContain("s@cret");
    const secrets = await s.secrets();
    // No APNs key yet: skipped.
    expect(Object.keys(secrets).sort()).toEqual([DATABASE_PASSWORD_ENTRY, "master.key", "tls/key.pem"]);
    expect(new TextDecoder().decode(secrets[DATABASE_PASSWORD_ENTRY])).toBe("s@cret");
    expect((await s.recoveryKey()).header).toEqual({ method: "random" });
  });
});
