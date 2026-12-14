// Shared by the recording profiles. A pipe lets the recorder choose exactly
// when a child may finish, even on a slow machine.
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { rawDataBytes, utf8Decode } from "@agent-bridge/protocol";

import type { Run } from "./run.js";
import { lifecycle, type Scenario, start } from "./scenarios.js";

function pipe(r: Run, name: string) {
  const path = join(r.ws.cwd, name);
  const result = Bun.spawnSync(["mkfifo", path]);
  if (result.exitCode !== 0) throw new Error(`cannot create ${name}`);
  return (message = "received") =>
    r.rec.until(`a reader of ${name}`, () => {
      let fd: number;
      try {
        fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENXIO") return false;
        throw error;
      }
      try {
        writeSync(fd, `${message}\n`);
      } finally {
        closeSync(fd);
      }
      return true;
    });
}

/** After a foreground Stop the agent can still report busy for its background work. */
async function prompt(r: Run, text: string, label: string) {
  const mark = r.hookMark();
  await r.submit(text);
  await r.waitHook(r.agent.dialect.hooks.stop, mark);
  await r.snap(label);
}

/** Only records of this session count, including followed child records. */
function observed(r: Run, pattern: RegExp, count = 1) {
  return r.rec.until(`${count} transcript record(s) matching ${pattern.source}`, () => {
    let seen = 0;
    for (const output of r.rec.outputs) {
      if (output.type !== "store_raw" || output.session !== r.main || output.record.channel !== "transcript") continue;
      if (pattern.test(utf8Decode(rawDataBytes(output.record.data))) && ++seen >= count) return true;
    }
    return false;
  });
}

function capture(name: string, description: string, step: (r: Run) => Promise<void>, permissions: Scenario["permissions"] = "allow"): Scenario {
  return {
    name,
    description,
    permissions,
    async run(r) {
      await start(r);
      await step(r);
      await r.snap("final");
      await r.exitOrKill(r.main);
    },
  };
}

function commands(r: Run, style: string) {
  const first = pipe(r, "signal-a"),
    second = pipe(r, "signal-b");
  const text = `Use ${style} to launch two independent background shell commands in this workspace: 'cat signal-a; echo OUTPUT_ALPHA' and 'cat signal-b; echo OUTPUT_BETA'. Both wait for external input via named pipes. Do not run other commands, do not wait for results and do not poll. Reply STARTED with their ids immediately.`;
  return { start: () => prompt(r, text, "running"), first, second };
}

async function children(r: Run, verb: string) {
  const first = pipe(r, "gate-a"),
    second = pipe(r, "gate-b");
  await prompt(
    r,
    `Spawn two children concurrently with ${verb} named alpha and beta. Tell alpha to run cat gate-a and beta to run cat gate-b. These are named pipes supplied by the test host. Each must wait for its output and report it. Do not poll or wait yourself. Reply STARTED when both have started.`,
    "children",
  );
  return { first, second };
}

function nested(verb: string, finish: (r: Run) => Promise<void>) {
  return capture("subagent-nested", "A child starts its own child that reports a command result.", async (r) => {
    const task = `Use ${verb} to start a subagent named inner. Tell inner to run echo NESTED via shell in this directory and return exactly its output. Wait for the result and report it.`;
    await r.submit(`Use ${verb} to create one child named outer. Set its instructions exactly to: ${task} Do not run the command yourself. Wait for the outer child to report.`);
    await finish(r);
  });
}

function terminate(setup: (r: Run) => Promise<void>): Scenario {
  return {
    name: "background-terminate",
    description: "A client terminates the session with background work still running.",
    config: lifecycle,
    permissions: "allow",
    async run(r) {
      await start(r);
      await setup(r);
      const client = await r.rec.connect("phone");
      const closed = await client.call("session/close", { session: r.main, mode: "terminate", idempotency_key: "terminate" });
      if (!closed.ok) throw new Error("session/close failed");
      await r.exited();
      await r.rec.until("the exit reported", () => r.rec.closed.has(r.main));
    },
  };
}

export const background = { terminate, pipe, prompt, observed, capture, commands, children, nested };
