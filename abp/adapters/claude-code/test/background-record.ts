import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { RecordKit, Run, Scenario } from "../../../tools/dev/src/record/profile.js";

async function closePicker(r: Run) {
  const close = /esc to close/i;
  if (close.test(r.screen())) r.keys("escape");
  await r.waitScreenGone(close);
}

async function details(r: Run, title: RegExp) {
  await r.submit("/tasks");
  await r.waitScreen(/x to stop/i);
  await r.snap("picker");
  const view = r.screen().split("❯ /tasks").at(-1) ?? "";
  if (!title.test(view)) throw new Error("unexpected selected task");
  return view;
}

export function backgroundScenarios({ capture, terminate, pipe, prompt, commands, observed, children, nested }: RecordKit["background"]): Scenario[] {
  const style = "Bash tool with run_in_background=true";
  const childEvents = (r: Run, event: string) => r.rec.until(`two ${event}`, () => r.rec.hooks.filter((h) => h.event === event).length >= 2);
  return [
    capture("background-id-probe", "Look for native addressing through a task argument.", async (r) => {
      const gates = ["west", "east", "north"];
      for (const g of gates) pipe(r, g);
      await prompt(
        r,
        `Use ${style} exactly three times to run 'cat west', 'cat east' and 'cat north'. All named pipes are controlled by the test. Do not poll or wait. Reply STARTED with all three ids.`,
        "running",
      );
      const tasks = r.rec.hooks.find((h) => h.event === "Stop")?.payload.background_tasks as { id: string }[];
      if (tasks?.length !== 3) throw Error("three shells required");
      await r.submit(`/tasks ${tasks[0]!.id}`);
      await r.rec.until("native task view", () => /x to stop|Unknown (?:command|skill)/.test(r.screen()), 10000);
      await r.snap("id-probe");
      await closePicker(r);
      await details(r, /3 shells/);
      r.keys("down");
      await r.waitScreen(/[⏺●] cat .*running[\s\S]*❯ [⏺●] cat/);
      await r.quiet();
      await r.snap("second");
      r.keys("x");
      await r.waitScreenGone(/3 shells/);
      await r.snap("stop-second");
      await closePicker(r);
    }),
    terminate(async (r) => {
      pipe(r, "gate");
      await prompt(
        r,
        `Use ${style} exactly three times in this directory with the identical command 'cat gate' and the same description 'Wait on gate'. Each independently waits on the same named pipe controlled by the test host. Do not wait or poll. Reply STARTED with all three ids.`,
        "running",
      );
      await details(r, /3 shells/);
      r.keys("x");
      await r.waitScreenGone(/3 shells/);
      await r.snap("stop-newest");
      await closePicker(r);
      await r.snap("closed");
    }),
    capture("background-truncated", "Three shell rows with the same visible prefix. Stop the middle task from the list.", async (r) => {
      const names = ["alpha", "bravo", "charlie"];
      const cmds = names.map((n) => `mkdir -p records && printf 'waiting for an external signal in the workspace\\n' && cat gate-${n}`);
      for (const name of names) pipe(r, `gate-${name}`);
      await prompt(
        r,
        `Use ${style} three times. Execute each of the following three commands verbatim in order in this directory. Each waits on its own named pipe supplied by the test. Do not poll, check files or wait. Reply only STARTED and the three ids.\n${cmds.join("\n")}`,
        "running",
      );
      await details(r, /mkdir/);
      r.keys("down");
      await r.rec.until(
        "second shell",
        () =>
          r
            .screen()
            .split("Background")
            .at(-1)
            ?.split("\n")
            .filter((l) => l.includes("mkdir"))[1]
            ?.includes("❯") ?? false,
        5000,
      );
      await r.snap("second");
      r.keys("x");
      await r.waitScreenGone(/3 shells/);
      await r.snap("stop-one");
      await closePicker(r);
      await r.snap("closed");
      await observed(r, /<status>killed/);
    }),
    ...["multiple", "stop", "settled"].map((mode) =>
      capture(`background-${mode}`, "Two live shell commands, then completion or a targeted stop.", async (r) => {
        const { start, first, second } = commands(r, style);
        await start();
        if (mode === "stop") {
          const selected = (await details(r, /signal-[ab]/)).split("\n").find((line) => /^\s*❯.*signal-[ab]/.test(line));
          if (!selected) throw new Error("no selected shell");
          r.keys("x");
          await r.waitScreenGone(/2 shells/);
          await r.snap("stop-one");
          await closePicker(r);
          await (selected.includes("signal-a") ? second : first)();
          await prompt(r, "Report the status of these two tasks in one line without launching more work.", "stopped");
          return;
        }
        await first("FIRST_RESULT");
        await second("SECOND_RESULT");
        await observed(r, /<summary>Background command .*completed \(exit code 0\)/, 2);
        await r.waitHook("Stop", r.rec.hooks.findIndex((h) => h.event === "Stop") + 1);
        await r.snap("completed");
        if (mode === "settled") {
          await r.submit("/tasks");
          // "Completed" can appear in the last reply while /tasks is still in the composer.
          await r.waitScreen(/^\s*Background\s*$[\s\S]*?(?:Completed|Earlier in this session)[\s\S]*esc to close/im);
          await r.snap("settled");
          await closePicker(r);
        }
      }),
    ),
    ...["wake", "failure", "wake-mid-turn"].map((mode) =>
      capture(`background-${mode}`, "Observe a shell completion on the intended side of the turn boundary.", async (r) => {
        const release = pipe(r, "back");
        if (mode === "wake-mid-turn") {
          const front = pipe(r, "front");
          await r.submit(
            "Run exactly two Bash commands in order. Start 'cat back; exit 3' with run_in_background=true, then 'cat front' in the foreground. Named pipes are controlled externally. Wait for the foreground command and report both results briefly.",
          );
          await r.rec.until("second Bash", () => r.rec.hooks.filter((h) => h.event === "PreToolUse" && h.payload.tool_name === "Bash").length >= 2);
          await release();
          await observed(r, /<status>failed/);
          await r.snap("during");
          await front("READY");
          await r.waitHook("Stop");
          return;
        }
        await prompt(r, `Use ${style} exactly once for: cat back; ${mode === "wake" ? "echo APPLE" : "exit 3"}. Do not wait for the command. Reply STARTED immediately.`, "active");
        const mark = r.hookMark();
        await release();
        await observed(r, mode === "wake" ? /task_notification/ : /<status>failed/);
        await r.waitHook("Stop", mark);
      }),
    ),
    ...["start", "event", "expire", "stop"].map((mode) =>
      capture(`monitor-${mode}`, "Follow a stream through delivery, expiry or cancellation.", async (r) => {
        const release = pipe(r, "channel");
        const expire = mode === "expire";
        if (expire) pipe(r, "hold");
        const command = expire ? "echo STREAM-ONE; cat channel; cat hold" : "cat channel";
        await prompt(
          r,
          `Call the Monitor tool once (not Bash). Set description to Watch Orchard, command to '${command}', timeout_ms to ${expire ? 17500 : 120000}. This streams a named pipe the test controls. Reply WATCHING immediately. Do not inspect files.`,
          "watching",
        );
        await r.waitHook("PreToolUse");
        if (mode === "stop") {
          await details(r, /Watch Orchard/);
          r.keys("x");
          await r.waitScreenGone(/x to stop/i);
          await r.snap("cancelled");
          await closePicker(r);
          await prompt(r, "Only reply OK.", "notice");
          return;
        }
        if (expire) {
          await observed(r, /<event>[^<]*STREAM-ONE/);
          await release("STREAM-TWO");
          await observed(r, /<event>[^<]*STREAM-TWO/);
          await r.snap("second");
          await observed(r, /expired after .{1,18}2 events delivered/);
          return;
        }
        await release("ORCHARD-ONE\nORCHARD-TWO");
        await observed(r, /<event>[^<]*ORCHARD/);
      }),
    ),
    capture("subagent-background", "A child starts a background shell and monitor, then returns while an outer shell remains.", async (r) => {
      pipe(r, "outer-gate");
      const shell = pipe(r, "nested-shell");
      const monitor = pipe(r, "nested-watch");
      const finish = pipe(r, "finish-child");
      await r.submit(
        "Use Bash once with run_in_background=true to run cat outer-gate. Use Agent once with description Orchard in the background. Give the child these exact instructions: 'Use Bash with run_in_background=true for cat nested-shell. Use Monitor with description Watch Orchard, command cat nested-watch >/dev/null, timeout_ms 120000. Then use Bash in the foreground for cat finish-child and return FINISHED as soon as it unblocks. Never stop the background tools. All three named pipes are controlled by the test. Do not inspect files or use other commands.' Do not wait or poll. Reply STARTED.",
      );
      // The child can spell the same pipe with the workspace's absolute or resolved path.
      const gate = join(r.ws.cwd, "finish-child");
      const readers = new Set(["cat finish-child", "cat ./finish-child", `cat ${gate}`, `cat ${realpathSync(gate)}`]);
      await r.rec.until("child waiting to return", () =>
        r.rec.hooks.some(({ event, payload }) => {
          const input = payload.tool_input as { command?: string; run_in_background?: boolean } | undefined;
          return event === "PreToolUse" && typeof payload.agent_id === "string" && payload.tool_name === "Bash" && !input?.run_in_background && readers.has(input?.command ?? "");
        }),
      );
      await r.snap("child-active");
      const waiting = r.hookMark();
      await finish();
      await r.waitHook("SubagentStop", waiting);
      await observed(r, /<task-notification>.*FINISHED/);
      await r.waitHook("Stop", waiting);
      await r.snap("child-finished");
      await r.submit("/tasks");
      await r.waitScreen(/x to stop/i);
      await r.snap("waiting");
      r.keys("escape");
      await r.waitScreenGone(/x to stop/i);
      await shell();
      await monitor();
      await observed(r, /"operation":"remove".*<task-notification>.*<status>completed/, 2);
      await r.waitScreenGone(/1 monitor/);
      await r.snap("finished");
      await r.submit("/tasks");
      await r.waitScreen(/x to stop/i);
      await r.snap("remaining");
      r.keys("escape");
      await r.waitScreenGone(/x to stop/i);
    }),
    nested("Agent", async (r) => {
      await childEvents(r, "SubagentStart");
      await r.snap("grandchild");
      await childEvents(r, "SubagentStop");
    }),
    capture("subagent-parallel", "Children report independently after the parent turn.", async (r) => {
      const { first, second } = await children(r, "Agent");
      await first("ALPHA");
      await second("BETA");
      await childEvents(r, "SubagentStop");
    }),
    ...["stop", "message"].map((action) =>
      capture(`subagent-${action}`, "Select a specific background child in the native task view.", async (r) => {
        const release = pipe(r, "inbox");
        await prompt(
          r,
          "Use Agent once with description Orchard. Its sole task is to run cat inbox in the foreground, then return the result. This named pipe will receive input externally. Keep it in the background and reply STARTED now. Do not wait or poll.",
          "child-running",
        );
        await details(r, /Orchard/);
        if (action === "stop") {
          r.keys("x");
          await r.waitScreenGone(/x to stop/);
          await observed(r, /<status>killed/);
          return;
        }
        await r.waitScreen(/f to foreground/);
        r.keys("f");
        await r.waitScreen(/─+ Orchard/);
        await r.snap("foreground");
        await r.submit("After this command, reply QUEUED-RESULT.");
        await r.waitScreen(/1 queued/);
        // Preserve the queue receipt in the bridge journal before releasing the child.
        r.proc.flushScreen();
        await r.rec.settle();
        await r.snap("queued");
        await release();
        await r.waitHook("SubagentStop");
        await r.waitScreenGone(/esc to stop/i);
        await r.snap("done");
        if (!/─+ Orchard/.test(r.screen())) throw new Error("child view changed");
        const mark = r.hookMark();
        await r.submit("Reply only SECOND-RESULT.");
        await r.waitScreen(/esc to stop/i);
        r.proc.flushScreen();
        const stopped = await r.waitHook("SubagentStop", mark);
        await r.waitHook("Stop", r.rec.hooks.findIndex((h) => h.payload === stopped) + 1);
        // Ctrl-C in the completed child's view returns to main. Exit from there.
        if (/─+ Orchard/.test(r.screen())) {
          r.keys("ctrl+c");
          await r.waitScreenGone(/─+ Orchard/);
        }
      }),
    ),
    capture(
      "permission-subagent",
      "The parent shows a permission request with a child id.",
      async (r) => {
        await r.submit(
          "Start a child with Agent named perm_child. Only this child should do this work: Use the Write tool to create proof.txt containing CHILD in the current directory. Do not use Bash. Wait for it. Do not retry if denied.",
        );
        await r.waitScreen(/Do you want to create/i);
        await r.waitHook("PermissionRequest");
        await r.quiet(600, 15_000).catch(() => undefined);
        await r.snap("owner");
        await r.choose(/^No\b/i);
        await r.waitScreenGone(/Do you want to create/i);
      },
      "ask",
    ),
  ];
}
