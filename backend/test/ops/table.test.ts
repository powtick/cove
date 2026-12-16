// The operation table holds together: names, errors, pages, topics, ABP policy.
import { describe, expect, test } from "bun:test";
import { METHOD_CATEGORIES, ResolutionSchema } from "@agent-bridge/protocol";
import type * as z from "zod";

import {
  ABP_ERROR_NAMES,
  ABP_POLICY,
  CLIENT_ROUTES,
  CONNECTION_METHODS,
  ERRORS,
  exitCodeOf,
  httpStatusOf,
  InteractionCancelReasonSchema,
  isErrorName,
  NOTIFICATIONS,
  OP_NAME_RE,
  OPS,
  type OpSpec,
  ReportedSwitchReason,
  ServiceSwitchReasonSchema,
  SNAKE_NAME_RE,
  TOPICS,
  type TopicSpec,
} from "../../src/ops/index.js";
import { explicitErrors, generalErrors } from "./explicit-errors.js";

const table: Readonly<Record<string, OpSpec>> = OPS;
const topics: Readonly<Record<string, TopicSpec>> = TOPICS;
const entries = Object.entries(table);

function keysOf(schema: z.ZodType): string[] {
  const shape = (schema as { shape?: Record<string, unknown> }).shape;
  return shape ? Object.keys(shape) : [];
}

describe("operations", () => {
  test.each(entries)("%s is named resource/action", (name) => {
    expect(name).toMatch(OP_NAME_RE);
  });

  test.each(entries)("%s lists only its own known errors", (name, op) => {
    const required = explicitErrors.get(name) ?? [];
    for (const error of op.errors) {
      expect(isErrorName(error)).toBe(true);
      if (generalErrors.has(error)) expect(required).toContain(error);
    }
    for (const error of required) expect(op.errors).toContain(error);
    expect(new Set(op.errors).size).toBe(op.errors.length);
  });

  test.each(entries)("%s says who may call it", (_, op) => {
    expect(op.callers.length).toBeGreaterThan(0);
    for (const scope of op.scope) expect(scope).toBe("self");
  });

  test.each(entries.filter(([, op]) => op.paged))("%s takes after and limit and returns items and next", (_, op) => {
    expect(keysOf(op.params)).toEqual(expect.arrayContaining(["after", "limit"]));
    expect(keysOf(op.result)).toEqual(expect.arrayContaining(["items", "next"]));
  });

  test.each(entries.filter(([, op]) => !op.paged))("%s is not paged and takes no after", (_, op) => {
    expect(keysOf(op.params)).not.toContain("after");
  });

  test.each(entries.filter(([, op]) => op.topic !== undefined))("%s returns the cursor of its topic", (name, op) => {
    expect(keysOf(op.result)).toContain("cursor");
    expect(topics[op.topic!]?.initial).toBe(name);
  });

  test("every topic read from a list names that list", () => {
    for (const [topic, spec] of Object.entries(topics)) {
      if (spec.initial === undefined) continue;
      expect<string | undefined>(table[spec.initial]?.topic).toBe(topic);
    }
  });

  test("writes that make something new or reach a node twice take a request id", () => {
    const needsRequestId = ["session/create", "session/resume", "worktree/create", "fs/write", "node/create_join", "client/create_pairing", "provider/create", "task/create", "task/run"];
    for (const name of needsRequestId) expect(keysOf(table[name]!.params)).toContain("request_id");
  });
});

test("cancellation labels cover the known ABP reasons without closing the wire field", () => {
  const wire = ResolutionSchema.shape.cancel_reason;
  expect(wire.unwrap().meta()?.examples).toEqual(InteractionCancelReasonSchema.options);
  expect(wire.parse("future")).toBe("future");
  expect(InteractionCancelReasonSchema.safeParse("future").success).toBe(false);
});

describe("errors", () => {
  test("switch history accepts stable reasons and rejects arbitrary node output", () => {
    const page = OPS["session/switch_history"].result;
    const failed = { id: "r", at: "2026-12-07T01:55:00Z", input_id: "input", target: { service: null }, outcome: "failed" };
    for (const reason of ServiceSwitchReasonSchema.options) {
      expect(ReportedSwitchReason.parse(reason)).toBe(reason);
      expect(page.parse({ items: [{ ...failed, reason }] }).items[0]?.reason).toBe(reason);
    }
    expect(ReportedSwitchReason.parse("untrusted node details")).toBe("internal");
    expect(page.safeParse({ items: [{ ...failed, reason: "untrusted node details" }] }).success).toBe(false);
    expect(page.safeParse({ items: [{ ...failed, outcome: "switched" }] }).success).toBe(true);
  });

  test.each(Object.entries(ERRORS))("%s is snake_case and agrees with ABP about owning the name", (name, spec) => {
    expect(name).toMatch(SNAKE_NAME_RE);
    expect(ABP_ERROR_NAMES.has(name)).toBe(spec.abp);
  });

  test("CLI exit codes follow the error classes", () => {
    expect(exitCodeOf("invalid_rule")).toBe(2);
    expect(exitCodeOf("not_found")).toBe(3);
    expect(exitCodeOf("forbidden")).toBe(4);
    expect(exitCodeOf("db_busy")).toBe(5);
    expect(exitCodeOf("result_unknown")).toBe(6);
    expect(exitCodeOf("client_outdated")).toBe(7);
    expect(exitCodeOf("internal")).toBe(1);
    expect(exitCodeOf("_unknown_to_this_version", -32603)).toBe(1);
    expect(exitCodeOf("_unknown_to_this_version", -32009)).toBe(5);
  });

  test("HTTP statuses", () => {
    expect(httpStatusOf("invalid_credentials")).toBe(401);
    expect(httpStatusOf("rate_limited")).toBe(429);
    expect(httpStatusOf("attachment_too_large")).toBe(413);
    expect(httpStatusOf("not_found")).toBe(404);
  });

  test("/abp and /notify refuse a bad credential with 401, whatever the reason", () => {
    const abp = CLIENT_ROUTES["GET /abp"].errors;
    expect([...abp].sort()).toEqual(["credential_revoked", "invalid_credentials"]);
    for (const name of abp) expect(httpStatusOf(name)).toBe(401);
    expect(CLIENT_ROUTES["GET /notify"].errors).toEqual([...abp, "module_disabled", "forbidden"]);
  });
});

describe("ABP gateway policy", () => {
  test("covers every ABP method, no more", () => {
    expect(Object.keys(ABP_POLICY).sort()).toEqual(Object.keys(METHOD_CATEGORIES).sort());
  });

  test("refused methods point at existing operations", () => {
    for (const policy of Object.values(ABP_POLICY)) {
      if (policy.kind === "reject" && "instead" in policy && policy.instead !== undefined) expect(Object.keys(OPS)).toContain(policy.instead);
    }
  });
});

describe("connection methods and notifications", () => {
  test("connection methods are single words and list known errors", () => {
    for (const [name, method] of Object.entries(CONNECTION_METHODS)) {
      expect(name).toMatch(/^[a-z]+$/);
      for (const error of method.errors) expect(isErrorName(error)).toBe(true);
    }
  });

  test("notification names do not collide with operations", () => {
    for (const name of Object.keys(NOTIFICATIONS)) expect(Object.keys(OPS)).not.toContain(name);
  });
});

test("the ops package exports the _cove API version clients send", async () => {
  const ops = await import("../../src/ops/index.js");
  const constants = await import("../../src/shared/constants.js");
  expect(ops.COVE_API_VERSION).toBe(constants.COVE_API_VERSION);
});
