// docs/architecture/api.md and the table say the same: every operation listed there is in the table and the other
// way round, with the same callers, paging, milestone, errors and scope. This also covers the ABP methods,
// topics, notifications, HTTP routes and node messages.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type * as z from "zod";
import { CLI_ABP_METHODS } from "../../src/ops/abp-policy.js";
import { ABP_POLICY, type Caller, CLIENT_ROUTES, isErrorName, NODE_ROUTES, NOTIFICATIONS, OPS, type OpSpec, type Scope, TOPICS, TopicHomeReasonSchema } from "../../src/ops/index.js";
import { HubToNodeSchema, NodeToHubSchema } from "../../src/ops/node-control.js";
import { explicitErrors, generalErrors } from "./explicit-errors.js";

const read = (name: string) => readFileSync(new URL(`../../../docs/architecture/${name}`, import.meta.url), "utf8");
const DOC = read("api.md");
test("the API title stands alone and home support belongs to the control hello", () => {
  expect(DOC).toMatch(/^# [^\n]+\n\n/);
  expect(DOC.split("\n").find((line) => line.startsWith("| `POST /node/join`"))).not.toContain("topic_homes");
  expect(DOC.split("\n").find((line) => line.startsWith("| `hello` | `{ protocol:"))).toContain("topic_homes");
});

test("the topic failure table documents the full wire vocabulary", () => {
  const section = read("topics.md").split("| Failure | Allowed reasons |")[1]?.split("\n\n")[0] ?? "";
  expect(Array.from(section.matchAll(/`([^`]+)`/g), (m) => m[1])).toEqual(TopicHomeReasonSchema.options);
});

const SCOPES: readonly Scope[] = ["self"];

interface Row {
  readonly section: string;
  readonly cells: Readonly<Record<string, string>>;
}

/** Rows of every table, by the heading (`### 3.2 …`) they are under and their header names. */
function tables(doc: string): Row[] {
  const rows: Row[] = [];
  let section = "";
  let header: string[] | undefined;
  for (const line of doc.split("\n")) {
    if (line.startsWith("#")) section = line.replace(/^#+\s*/, "");
    if (!line.startsWith("|")) {
      header = undefined;
      continue;
    }
    const cells = line
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((c) => c.trim());
    if (header === undefined) header = cells;
    else if (!cells.every((c) => /^-+$/.test(c))) rows.push({ section, cells: Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])) });
  }
  return rows;
}

const spans = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
/** Plugins, session topics and the inbox have pages of their own; `plugins 5.1` cannot be taken for a section of api.md. */
const pageOf = (name: string) => tables(read(`${name}.md`)).map((row) => ({ ...row, section: `${name} ${row.section}` }));
const ROWS = [...tables(DOC), ...pageOf("plugins"), ...pageOf("topics"), ...pageOf("inbox")];
const rowsIn = (prefix: string) => ROWS.filter((r) => r.section.startsWith(prefix));

/** Operation rows of §1.4, §3.2–§3.8, of plugins.md §5.1, of topics.md §4.1 and of inbox.md §4.1, one per operation name in the first cell. */
function opRows(): [string, Row][] {
  const sections = ["1.4", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "plugins 5.1", "topics 4.1", "inbox 4.1"];
  return sections.flatMap((s) => rowsIn(s)).flatMap((row) => spans(row.cells.Operation ?? "").map((name): [string, Row] => [name, row]));
}

function callersOf(who: string): Caller[] {
  const head = who.split(";")[0]!.replace(/\(.*?\)/g, "");
  const map: Record<string, Caller> = { C: "client", CLI: "cli", T: "task" };
  return head.split("·").map((part) => map[part.trim()]!);
}

function milestoneOf(row: Row): string {
  if (row.section.startsWith("3.6")) return "M6";
  if (row.section.startsWith("3.7")) return "M4";
  if (row.section.startsWith("plugins")) return "M5";
  if (row.section.startsWith("topics")) return "M8";
  if (row.section.startsWith("inbox")) return "M9";
  if (row.section.startsWith("3.8")) return row.cells.Operation!.includes("(M1)") ? "M1" : "M2";
  return /M\d[ab]?/.exec(row.cells.M ?? "")![0];
}

const OP_ROWS = opRows();
const table = OPS as Record<string, OpSpec>;

describe("api.md operations", () => {
  test("every operation in api.md is in the table and every one in the table is in api.md", () => {
    expect(
      opRows()
        .map(([name]) => name)
        .sort(),
    ).toEqual(Object.keys(OPS).sort());
  });

  test.each(OP_ROWS)("%s: callers, paging and milestone agree", (name, row) => {
    const op = table[name]!;
    const who = row.cells["Who / permission"] ?? row.cells.Who!;
    expect([...op.callers].sort()).toEqual(callersOf(who).sort());
    expect(op.paged).toBe((row.cells.Page ?? "") === "Paginated");
    expect<string>(op.milestone).toBe(milestoneOf(row));
  });

  test.each(OP_ROWS)("%s: errors agree", (name, row) => {
    const op = table[name]!;
    const listed = new Set(spans(row.cells.Errors ?? "").map((s) => s.split(" ")[0]!));
    const required = explicitErrors.get(name) ?? [];
    const doc = [...listed].filter((e) => isErrorName(e) && (required.includes(e) || !generalErrors.has(e)));
    const code = op.errors.filter((e) => required.includes(e) || e !== "host_unreachable");
    expect<string[]>([...code].sort()).toEqual(doc.sort());
  });

  test.each(OP_ROWS)("%s: scope agrees where api.md names one", (name, row) => {
    const who = row.cells["Who / permission"] ?? "";
    const named = spans(who.split(";").slice(1).join(";")).filter((s): s is Scope => (SCOPES as readonly string[]).includes(s));
    expect([...table[name]!.scope].sort()).toEqual(named.sort());
  });
});

describe("api.md subscriptions, notifications, HTTP and node messages", () => {
  test("every CLI ABP method is admitted and documented in the CLI allowlist", () => {
    const cli = DOC.split("\n").find((line) => line.includes("via `cli_call`") && line.includes("session/background_stop"))!;
    for (const method of CLI_ABP_METHODS) {
      expect(ABP_POLICY[method].kind).toBe("pass");
      expect(spans(cli)).toContain(method);
    }
  });

  test("ABP methods (§3.1, plus initialize and ping answered by the gateway)", () => {
    const listed = rowsIn("3.1").flatMap((r) => spans(r.cells.Method ?? ""));
    expect([...listed, "initialize", "ping"].sort()).toEqual(Object.keys(ABP_POLICY).sort());
  });

  test("topics (§4.2, plugins.md §5.2, topics.md §4.2, inbox.md §4.2)", () => {
    expect([...rowsIn("4.2"), ...rowsIn("plugins 5.2"), ...rowsIn("topics 4.2"), ...rowsIn("inbox 4.2")].flatMap((r) => spans(r.cells.topic ?? "").slice(0, 1)).sort()).toEqual(
      Object.keys(TOPICS).sort(),
    );
  });

  test("notifications (§4.4, plus `_cove/changed` of §4.2)", () => {
    const listed = rowsIn("4.4").flatMap((r) => spans(r.cells.Notification ?? "").map((s) => s.replace(/^_cove\//, "")));
    expect([...listed, "changed"].sort()).toEqual(Object.keys(NOTIFICATIONS).sort());
  });

  test("HTTP routes (§5.1, §5.2)", () => {
    const listed = rowsIn("5.").flatMap((r) => spans(r.cells["Method path"] ?? "").slice(0, 1));
    expect(listed.sort()).toEqual([...Object.keys(CLIENT_ROUTES), ...Object.keys(NODE_ROUTES)].sort());
  });

  test("node control messages (§6)", () => {
    const types = (schema: z.ZodUnion) =>
      schema.options.flatMap((o) => {
        const type = (o as { shape?: { type?: { value?: unknown } } }).shape?.type?.value;
        return typeof type === "string" ? [type] : [];
      });
    const listed = rowsIn("6").flatMap((r) => spans(r.cells.type ?? ""));
    expect(listed.sort()).toEqual([...types(NodeToHubSchema), ...types(HubToNodeSchema)].sort());
  });
});
