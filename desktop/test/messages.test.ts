import { describe, expect, test } from "bun:test";
import en from "../../design/strings/en.json";
import { errorSentence, makeT } from "../../design/strings/format.js";
import zh from "../../design/strings/zh.json";
import { operationError, sendFailure } from "../src/renderer/src/data/messages";

/**
 * What the hub can refuse on the session page with (the backend's list for the frontend: sending,
 * the queue, steering and interrupting, cards, settings, commands, resuming, forking, rewinding).
 * Each has its own sentence (states.md §1 “Errors”), none falls back to “Couldn't complete the action”.
 */
const SESSION_PAGE = [
  "stale_request",
  "not_idle",
  "queue_full",
  "command_interactive",
  "command_unknown",
  "input_not_editable",
  "unknown_input",
  "capability_missing",
  "not_working",
  "interaction_pending",
  "interaction_resolving",
  "persist_not_confirmed",
  "dialog_gone",
  "unknown_interaction",
  "unknown_session",
  "unknown_turn",
  "action_unavailable",
  "timed_out",
  "not_resumable",
  "already_live",
  "launch_failed",
  "preview_stale",
  "host_unreachable",
  "file_exists",
  "branch_exists",
  "git_failed",
  "service_removed",
  "service_not_for_agent",
  "agent_unavailable",
  "config_busy",
] as const;

test("session recovery explains why an answer or ordinary message could not be sent", () => {
  const vars = { machine: "Mac", agent: "Codex" };
  expect(sendFailure(makeT(zh), "store_failed", vars)).toBe("Cove 正在恢复这个会话，稍后再试");
  expect(sendFailure(makeT(en), "store_failed", vars)).toBe("Cove is restoring this session. Try again later");
});

describe("the hub's refusals on the session page are said in words", () => {
  for (const [lang, strings] of [
    ["zh", zh],
    ["en", en],
  ] as const) {
    test(lang, () => {
      const t = makeT(strings);
      const generic = t("errors.generic");
      expect(SESSION_PAGE.filter((name) => operationError(t, name) === generic)).toEqual([]);
    });
  }
});

describe("a turn still running: a message cannot go yet, a setting waits for its end", () => {
  test("zh", () => {
    const t = makeT(zh);
    expect(operationError(t, "not_idle")).toBe("无法发送：这一轮还没有结束");
    expect(operationError(t, "config_busy")).toBe(t("errors.configBusy"));
    expect(errorSentence(t, "not_idle", "errors.cannotSend")).toBe(operationError(t, "not_idle"));
  });
});

test("delivery failures keep their context and final refusals say why", () => {
  const vars = { machine: "mini", agent: "agent" };
  for (const t of [makeT(zh), makeT(en)]) {
    for (const code of ["command_interactive", "command_unknown", "capability_missing", "input_not_editable", "unknown_session"]) {
      expect(sendFailure(t, code, vars)).toBe(operationError(t, code));
    }
    expect(sendFailure(t, "not_idle", vars)).toBe(t("sendFailure.busy", vars));
    expect(sendFailure(t, "host_unreachable", vars)).toBe(t("sendFailure.offline", vars));
  }
});
