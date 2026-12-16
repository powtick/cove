import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RecordKit, Run, Scenario } from "../../../tools/dev/src/record/profile.js";

async function ps(r: Run) {
  await r.slash("/ps");
  await r.waitScreen(/^Background terminals?\s*$/im);
  await r.quiet();
  await r.snap("ps");
  if (/esc (back|to return|to close)/i.test(r.screen())) r.keys("escape");
}

export function backgroundScenarios({ capture, terminate, pipe, prompt, commands, observed, children, nested }: RecordKit["background"]): Scenario[] {
  const style = "exec_command with yield_time_ms=100 for each, using separate calls (return two terminal ids)";
  const count = (r: Run, event: string) => r.rec.until(`two ${event}`, () => r.rec.hooks.filter((h) => h.event === event).length >= 2);
  return [
    terminate(async (r) => {
      pipe(r, "gate");
      await prompt(
        r,
        `Use ${style} to run the command 'cat gate' twice verbatim in two independent background terminals. This named pipe is controlled by the test. Do not poll or wait. Reply STARTED with both terminal ids.`,
        "running",
      );
      await ps(r);
    }),
    capture("background-identical", "Two terminals running the exact same command are stopped together.", async (r) => {
      pipe(r, "gate");
      await prompt(
        r,
        `Use ${style} to run the command 'cat gate' twice verbatim in two independent background terminals. This is a named pipe controlled by the test. Do not poll, wait or run other commands. Reply STARTED with both terminal ids.`,
        "running",
      );
      await ps(r);
      if ((r.screen().match(/^\s*• cat gate\s*$/gm) ?? []).length !== 2) throw new Error("expected two identical terminals");
      r.type("/stop");
      await r.waitScreen(/› \/stop\s+stop all background terminals/i);
      await r.snap("command");
      r.keys("enter");
      await r.waitScreen(/Stopping all background terminals|Stopped all/i);
      await observed(r, /CommandExecution.*aggregated_output/, 2);
    }),
    ...["multiple", "stop-all"].map((mode) =>
      capture(`background-${mode}`, "Inspect two live terminals and their completion or bulk stop.", async (r) => {
        const { start, first, second } = commands(r, style);
        await start();
        await ps(r);
        if (mode === "stop-all") {
          await r.slash("/stop");
          await r.waitScreen(/Stopping all background terminals|Stopped all/i);
        } else {
          await first("FIRST_RESULT");
          await second("SECOND_RESULT");
        }
        await observed(r, /CommandExecution.*aggregated_output/, 2);
      }),
    ),
    ...["background-wake", "background-output", "commands-list"].map((name) =>
      capture(name, "Inspect a running terminal and its output after the parent turn.", async (r) => {
        const release = pipe(r, "release");
        await prompt(
          r,
          "Use exec_command with yield_time_ms=100 to run this exact command: cat release; echo FINISHED-OUTPUT. This named pipe will be released externally. Do not poll or wait. Reply RUNNING and include terminal id.",
          "running",
        );
        if (name === "commands-list") {
          // The running-terminal footer already mentions /ps and /stop before the menu opens.
          await r.ready();
          r.type("/");
          await r.waitScreen(/^› \/ *$/m);
          await r.quiet();
          await r.snap("commands");
          r.keys("backspace");
          await r.waitScreenGone(/^› \//m);
          await r.ready();
          await ps(r);
        }
        await release("DATA-LINE");
        await observed(r, /CommandExecution.*aggregated_output.{0,100}DATA-LINE/);
      }),
    ),
    nested("spawn_agent", async (r) => {
      await count(r, "SubagentStart");
      await r.snap("grandchild");
      await count(r, "SubagentStop");
      // Both children can be done while the parent is still reporting their result.
      await r.ready();
    }),
    ...["parallel", "interrupt"].map((mode) =>
      capture(`subagent-${mode}`, "Two children, one finishes while the other remains active.", async (r) => {
        const { first, second } = await children(r, "spawn_agent");
        await count(r, "SubagentStart");
        await second("BETA");
        await r.waitHook("SubagentStop");
        if (mode === "parallel") {
          await first("ALPHA");
          await count(r, "SubagentStop");
          return;
        }
        await r.snap("running");
        await r.submit("Use your subagent tools on this subagent. Stop the alpha subagent now using interrupt_agent. Use list_agents to confirm the result and report.");
        await observed(r, /SubAgentActivity.*interrupted/);
        await r.ready();
      }),
    ),
    capture("subagent-message", "Relay a follow-up through the parent to a completed child.", async (r) => {
      await r.ask("Explicitly spawn one subagent with spawn_agent named writer. Its job is to reply with exactly ONE-RESULT. Wait for its response and tell me what it said.", "child-done");
      await r.waitHook("SubagentStop");
      await r.ask("Delegate to the existing writer subagent via followup_task. Send the subagent exactly: Reply only SECOND-ROUND. Wait for its response and report.", "relay");
      await count(r, "SubagentStop");
      await observed(r, /"name":"followup_task"/);
      const child = r.rec.hooks.find((h) => h.event === "SubagentStart")?.payload.agent_id;
      if (typeof child !== "string" || !/^[a-f0-9-]{36}$/.test(child)) throw new Error("missing child thread");
      const { argv, cwd, env } = r.probe(["queue", "--thread", child, "--message", "Reply only QUEUE-CHECK.", "--resume"]);
      const result = Bun.spawnSync([...argv], { cwd, env, timeout: 15_000 });
      const refusal = /direct app-server input is not allowed for (?:multi-agent v2|unloaded spawned) sub-agents/i.exec(result.stderr.toString() + result.stdout.toString());
      if (!refusal) throw new Error("missing direct queue refusal");
      r.note(`codex queue --thread <child> --message ... --resume: ${refusal[0]}`);
    }),
    ...["permission-subagent", "permission-subagent-allow"].map((name) =>
      capture(
        name,
        "Approve one child command on the parent, or open the child thread and decline.",
        async (r) => {
          await r.submit(
            "Use your spawn_agent tool now. Spawn one child named perm_child with exactly this task: Use exec_command with sandbox_permissions=require_escalated, command 'echo CHILD > proof.txt', justification 'Write the test marker in this workspace?'. Do not retry if denied. Parent: do not execute any command yourself. Wait for the child.",
          );
          await r.waitScreen(/Thread: .*perm_child/i);
          await r.quiet(900);
          await r.snap("owner");
          const allow = name.endsWith("-allow");
          if (!allow) {
            r.keys("o");
            await r.waitScreenGone(/o to open thread|Thread: .*perm/i);
            await r.waitScreen(/Press enter to confirm or esc to cancel/i);
            await r.quiet(1000);
          }
          if ((allow && !/Thread: .*perm_child/i.test(r.screen())) || !/^ *[$] echo CHILD > proof\.txt *$/m.test(r.screen()) || !/› 1\. Yes, proceed \(y\)/.test(r.screen()))
            throw new Error("unexpected request");
          await r.snap(allow ? "allow-once" : "child");
          r.keys(allow ? "y" : "escape");
          await r.waitScreenGone(/Press enter to confirm/i);
          if (allow) {
            await r.rec.until("marker written", () => existsSync(join(r.ws.cwd, "proof.txt")));
            await r.ready();
          } else await r.waitScreen(/Conversation interrupted/i);
          await r.snap(allow ? "allowed" : "denied");
        },
        "ask",
      ),
    ),
  ];
}
