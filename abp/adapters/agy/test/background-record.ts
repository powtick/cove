import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rawRecordText } from "@agent-bridge/protocol";
import type { RecordKit, Run, Scenario } from "../../../tools/dev/src/record/profile.js";
import { KILL_TASK_HINT } from "../src/task-input.js";

// The status line switched from "N subagent(s)" to a count and an /agents shortcut.
const activeChildren = /· \d+ subagent(?:\(s\)|s? · \/agents)/;

async function tasks(r: Run) {
  // Wait for the completion row naming the command, so the typed screen is recorded before Enter.
  r.type("/tasks");
  await r.waitScreen(/View background tasks/, 5_000).catch(() => undefined);
  for (let attempt = 0; attempt < 3; attempt++) {
    r.keys("enter");
    try {
      // Enter sometimes arrives before the picker opens; retry, and let the final wait below fail the recording.
      await r.waitScreen(KILL_TASK_HINT, 3_000);
      break;
    } catch {
      // The picker did not open yet.
    }
  }
  await r.waitScreen(KILL_TASK_HINT);
  await r.snap("picker");
}

async function closeTasks(r: Run) {
  r.keys("escape");
  await r.waitScreenGone(KILL_TASK_HINT);
  await r.waitScreen(/Exited .tasks/);
}

/** A child's assignment can repeat the expected reply. Wait for delivery in the parent and its subsequent Stop. */
async function parentReport(r: Run, ...results: RegExp[]) {
  await r.rec.until("the parent to finish reporting the results", () => {
    const parent = r.rec.hooks.find((h) => h.event === "SessionStart")?.payload.conversationId;
    if (typeof parent !== "string") return false;
    const pending = [...results];
    for (const output of r.rec.outputs) {
      if (output.type !== "store_raw" || output.session !== r.main) continue;
      const { record } = output;
      if (record.channel === "transcript" && record.label === undefined) {
        const text = rawRecordText(record) ?? "";
        const index = pending.findIndex((pattern) => pattern.test(text));
        if (index >= 0) pending.splice(index, 1);
      }
      if (pending.length === 0 && record.channel === "hook" && record.label === "Stop") {
        const stop = JSON.parse(rawRecordText(record) ?? "{}");
        if (stop.conversationId === parent) return true;
      }
    }
    return false;
  });
}

export function backgroundScenarios({ capture, terminate, pipe, prompt, commands, observed, children, nested }: RecordKit["background"]): Scenario[] {
  const style = "run_command tool with WaitMsBeforeAsync=1 for each asynchronously";
  const verb = "invoke_subagent (TypeName self)";
  return [
    capture("background-id-probe", "Look for native addressing through a task argument.", async (r) => {
      pipe(r, "west");
      pipe(r, "east");
      await prompt(
        r,
        `Use ${style} to run 'cat west', then schedule a */5 * * * * cron with Prompt 'Reply only APPLE', then start 'cat east' the same way as the first command. The named pipes are controlled externally. No other tools. Do not poll or wait. Reply STARTED with all the ids.`,
        "running",
      );
      const first = r.rec.hooks.find((h) => h.event === "PreToolUse")!.payload;
      await r.slash(`/tasks ${first.conversationId}/task-${first.stepIdx}`);
      await r.quiet();
      await r.snap("id-probe");
      if (KILL_TASK_HINT.test(r.screen())) await closeTasks(r);
      await tasks(r);
      await closeTasks(r);
    }),
    terminate(async (r) => {
      await prompt(
        r,
        "Use the schedule tool three times in order with the identical CronExpression '*/5 * * * *' and Prompt 'Reply only APPLE'. This is a disposable test. Report task ids immediately. Do not use other tools, poll or wait.",
        "scheduled",
      );
      await tasks(r);
      if ((r.screen().match(/cron .*running/g) ?? []).length !== 3) throw new Error("expected three schedules");
      r.keys("k");
      await r.waitScreen(/cron .+completed/i);
      await r.snap("stop-newest");
      await closeTasks(r);
      await r.snap("closed");
    }),
    ...["schedule-identical", "schedule-parallel"].map((scenario) =>
      capture(scenario, "Inspect matching cron rows and confirm cancellation by native step number.", async (r) => {
        const parallel = scenario === "schedule-parallel";
        const instruction = parallel ? "Make three parallel calls to the schedule tool in a single response" : "Use the schedule tool three times in order";
        await prompt(
          r,
          `${instruction}, each with CronExpression '*/1 * * * *', and with distinct prompts 'Reply only APPLE', 'Reply only BERRY', 'Reply only CHERRY'. This is a disposable test. Reply immediately with their task ids. Do not use other tools, poll or wait.`,
          "scheduled",
        );
        await tasks(r);
        if ((r.screen().match(/cron \(every 1 minutes\).*running/g) ?? []).length !== 3) throw new Error("expected three schedules");
        r.keys("down");
        await r.rec.until(
          "second cron selected",
          () =>
            r
              .screen()
              .split("Tasks\n")
              .at(-1)
              ?.split("\n")
              .filter((l) => l.includes("cron (every"))[1]
              ?.includes(">") ?? false,
        );
        await r.snap("second");
        r.keys("enter");
        await r.waitScreenGone(KILL_TASK_HINT);
        await r.snap("detail");
        r.keys("escape");
        await r.waitScreen(KILL_TASK_HINT);
        await r.snap("back");
        r.keys("k");
        await r.waitScreen(/cron .+(?:completed|cancelled)/i);
        await r.snap("cancelled");
        if (parallel) {
          r.keys("up");
          await r.waitScreen(/> ● .*cron .*running[\s\S]*● .*cron .*completed/);
          await r.snap("first");
          r.keys("k");
          await r.waitScreen(/> ● .*cron .*completed[\s\S]*● .*cron .*completed/);
          await r.snap("stopped-first");
        }
        await closeTasks(r);
      }),
    ),
    ...["multiple", "stop"].map((mode) =>
      capture(`background-${mode}`, "Inspect two live commands, completing both or cancelling one in the task list.", async (r) => {
        const { start, first, second } = commands(r, style);
        await start();
        await tasks(r);
        if (mode === "stop") {
          const selected = r
            .screen()
            .split("\n")
            .find((line) => /^\s*>.*signal-[ab]/.test(line));
          if (!selected) throw new Error("unidentified task");
          r.keys("k");
          await r.waitScreen(/cancelled|canceled|killed|stopped/i);
          await r.snap("stop-one");
          await closeTasks(r);
          await (selected.includes("signal-a") ? second : first)();
          await prompt(r, "Report the status of these two tasks in one line without launching more work.", "stopped");
        } else {
          await closeTasks(r);
          await first("FIRST_RESULT");
          await second("SECOND_RESULT");
          await parentReport(r, /SYSTEM_MESSAGE.*finished with result/, /SYSTEM_MESSAGE.*finished with result/);
        }
      }),
    ),
    capture("background-wake", "A command finishes while the parent is idle.", async (r) => {
      const release = pipe(r, "ready");
      await prompt(
        r,
        "Use run_command with WaitMsBeforeAsync=1, asynchronous once on this exact command: cat ready; echo APPLE. A test host controls this named pipe. Reply STARTED immediately and do not wait or poll.",
        "active",
      );
      await release("ORCHARD");
      await parentReport(r, /SYSTEM_MESSAGE.*finished with result/);
    }),
    capture("background-large-output", "A background command fails after printing 6000 lines. The parent receives a truncated preview with the exit code.", async (r) => {
      const release = pipe(r, "ready");
      await prompt(
        r,
        "Use run_command once with WaitMsBeforeAsync=1 on this exact command: `cat ready; seq 1 6000; false`. A test host controls the named pipe. Reply STARTED immediately. Do not wait, poll or retry. The failure is intentional. When notified, report only the exit code.",
        "active",
      );
      await release("BEGIN");
      await parentReport(r, /SYSTEM_MESSAGE.*finished with result:.*The tool's output was truncated.*Here is a preview.*Command exited with code 1\./);
    }),
    ...["timer", "cron", "cancel"].map((name) =>
      capture(`schedule-${name}`, "Observe delivery, cancellation by the parent or cancellation in the native task list.", async (r) => {
        const timer = name === "timer";
        const args = timer ? "DurationSeconds 60, Prompt AGY-ORCHARD-TIMER" : "CronExpression '*/5 * * * *', Prompt AGY-ORCHARD-CRON";
        await prompt(r, `Call the schedule tool now exactly once with ${args}. This is a disposable test. Report the task id immediately. Do not wait and do not use run_command.`, "scheduled");
        await tasks(r);
        if (name === "cancel") {
          if (!/^\s*>.*cron .+running/im.test(r.screen())) throw new Error("no selected schedule");
          r.keys("k");
          await r.waitScreen(/cancelled|No tasks|canceled|cron .+completed/i);
          await r.snap("cancelled");
          await closeTasks(r);
          return;
        }
        await closeTasks(r);
        if (timer) {
          await observed(r, /SYSTEM_MESSAGE.*\/task-\d+.*ORCHARD-TIMER/);
          await r.snap("fired");
          await parentReport(r, /SYSTEM_MESSAGE.*\/task-\d+.*ORCHARD-TIMER/);
          return;
        }
        await prompt(r, "Use manage_task list, then manage_task kill on the schedule just created. Confirm cancellation. Do not start anything else.", "removed");
        await r.waitScreenGone(/· 1 task\(s\)/);
      }),
    ),
    nested(verb, async (r) => {
      await r.waitScreen(/· 2 subagent(?:\(s\)|s · \/agents)/);
      await r.snap("grandchild");
      await parentReport(r, /SYSTEM_MESSAGE.*NESTED/);
      await r.waitScreenGone(activeChildren);
    }),
    capture("subagent-parallel", "Parallel responses wake the parent after its own turn.", async (r) => {
      const { first, second } = await children(r, verb);
      await first("ALPHA");
      await second("BETA");
      await parentReport(r, /SYSTEM_MESSAGE.*ALPHA/, /SYSTEM_MESSAGE.*BETA/);
      await r.waitScreenGone(activeChildren);
    }),
    capture("subagent-message", "The parent relays a message after the child's first result.", async (r) => {
      await r.submit("Explicitly spawn one subagent with invoke_subagent TypeName self named writer. Its job is to reply with exactly ONE-RESULT. Wait for its response and tell me what it said.");
      await parentReport(r, /SYSTEM_MESSAGE.*ONE-RESULT/);
      await r.waitScreenGone(activeChildren);
      await r.snap("child-done");
      await r.submit("Delegate to the existing writer subagent via send_message. Send the subagent exactly: Reply only SECOND-ROUND. Wait for its response and report.");
      await parentReport(r, /SYSTEM_MESSAGE.*SECOND-ROUND/);
      await r.waitScreenGone(activeChildren);
    }),
    capture("subagent-resume", "Resume an idle child from a separate process and check for restart side effects.", async (r) => {
      await r.submit("Use invoke_subagent TypeName self to launch a subagent with Role archive. Its only task is to reply ARCHIVED once. Wait for this child to report.");
      await parentReport(r, /SYSTEM_MESSAGE.*ARCHIVED/);
      const starts = r.rec.hooks.filter((h) => h.event === "SessionStart");
      const child = starts[1]?.payload.conversationId;
      if (starts.length !== 2 || typeof child !== "string" || !/^[a-f0-9-]{36}$/.test(child) || child === starts[0]?.payload.conversationId) throw new Error("missing completed child");
      await r.waitScreenGone(activeChildren);
      await r.snap("before-resume");
      const { argv, cwd, env } = r.probe(["--conversation", child, ...r.agent.model(r.options.launch).args, "--print", "Reply only ARCHIVE-RESUMED."]);
      const file = join(r.lab.home, ".gemini/antigravity-cli/brain", child, ".system_generated/logs/transcript_full.jsonl");
      const before = readFileSync(file, "utf8").length;
      const exit = await Bun.spawn([...argv], { cwd, env, stdout: "ignore", stderr: "ignore", timeout: 75_000 }).exited;
      const appended = readFileSync(file, "utf8").slice(before);
      const result = { exit, restart: /server restart/i.test(appended), settings: /USER_SETTINGS_CHANGE/.test(appended), prompt: /ARCHIVE-RESUMED/.test(appended) };
      r.note(`Separate --conversation --print on an idle child: ${JSON.stringify(result)}. Do not use this path to address active work.`);
      if (!result.prompt) throw new Error("no child follow-up");
    }),
    capture("subagent-kill", "The parent stops a child and confirms its status.", async (r) => {
      pipe(r, "later");
      await prompt(
        r,
        "Use invoke_subagent TypeName self to start one child named hold. It must run cat later in the workspace, a named pipe, in the foreground and wait. Do not wait yourself. Reply STARTED now.",
        "active",
      );
      await r.submit("Stop hold now using manage_subagents kill. Use manage_subagents list to confirm the result and report.");
      await parentReport(r, /Successfully killed|Killed roles/);
    }),
    capture("question-subagent", "Answer a child's question after the parent turn completes.", async (r) => {
      await r.submit(
        "Use invoke_subagent TypeName self only once to launch one child with Role fruit_child. Tell it to use the ask_question tool to ask the user Which fruit, with options Apple and Pear. Report the answer back to you. Wait for that agent, do not ask it yourself. Do not call other tools.",
      );
      await r.waitScreen(/ctrl.k answer.*alt.j manage/i);
      await parentReport(r);
      await r.snap("waiting");
      r.keys("alt+j");
      await r.waitScreen(/Question 1\/1:[\s\S]*1\. Apple[\s\S]*2\. Pear/i);
      await r.snap("question");
      r.keys("1");
      await observed(r, /A1: Apple/);
      await parentReport(r, /SYSTEM_MESSAGE.*Apple/i);
      await r.waitScreenGone(activeChildren);
    }),
    ...["permission-subagent", "permission-subagent-allow", "subagent-cancelled"].map((name) =>
      capture(
        name,
        name === "subagent-cancelled" ? "Deny a child's command and receive its cancellation notice on the next parent prompt." : "Inspect a child's request to delete the disposable scratch file.",
        async (r) => {
          const scratch = join(r.ws.cwd, "scratch.txt");
          writeFileSync(scratch, "temporary file\n");
          const request =
            "Use invoke_subagent TypeName self to launch one child with Role perm_child. Tell it to use run_command to execute exactly rm scratch.txt in the current workspace. Wait for it. Do not run it yourself.";
          await r.submit(name === "subagent-cancelled" ? `${request} Do not retry a denied command.` : request);
          await r.waitScreen(/needs approval/i);
          await parentReport(r);
          await r.snap("owner");
          if (name !== "permission-subagent-allow") {
            r.keys("alt+j");
            await r.waitScreen(/2\. No, deny/i);
            await r.snap("child");
            r.keys("2");
          } else {
            const hook = r.rec.hooks.filter((h) => h.event === "PreToolUse").at(-1)?.payload;
            const call = hook?.toolCall as { name?: string; args?: { CommandLine?: string } } | undefined;
            if (hook?.conversationId === hook?.rootConversationId || call?.name !== "run_command" || call.args?.CommandLine !== "rm scratch.txt" || !/ctrl.k approve/i.test(r.screen()))
              throw new Error("unexpected command");
            r.keys("ctrl+k");
            await r.rec.until("scratch removed", () => !existsSync(scratch));
          }
          await r.waitScreenGone(/ctrl.k approve|2\. No, deny/i);
          if (name === "permission-subagent-allow") {
            await parentReport(r, /SYSTEM_MESSAGE/);
            await r.waitScreenGone(activeChildren);
          } else await observed(r, /user denied permission/i);
          if (name === "subagent-cancelled") {
            await r.waitScreen(/esc back/i);
            await r.snap("denied");
            r.keys("escape");
            await r.waitScreenGone(/esc back/i);
            await r.waitScreen(/^>/m);
            await prompt(
              r,
              "Use manage_subagents list to check perm_child only, then report its status. Do not run any shell commands, do not create or restart a child and do not delete anything.",
              "status",
            );
            await observed(r, /has been explicitly canceled by the user/);
          }
        },
        "ask",
      ),
    ),
  ];
}
