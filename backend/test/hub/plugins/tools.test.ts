// Who calls a plugin's tool, as the plugin is told.
import { expect, test } from "bun:test";

import { replaceWorkspaces } from "../../../src/hub/db/repos/workspaces.js";
import { toolCaller } from "../../../src/hub/modules/plugins/tools.js";
import { openSchemaDatabase } from "../../db/database.js";

const now = new Date("2030-01-01T00:00:00Z");
const tree = { id: "tree-1", name: "shop", path: "/src/shop", main: true, live_sessions: 0 };
const shop = { id: "ws-shop", device: "mac", kind: "git" as const, name: "Shop folder", path: "/src/shop", repo: { name: "shop", identity: "git.example/ada/shop" }, worktrees: [tree] };
const local = { id: "ws-local", device: "mac", kind: "git" as const, name: "local", path: "/src/local", worktrees: [{ ...tree, id: "tree-2", name: "local", path: "/src/local" }] };
const notes = { id: "ws-notes", device: "mac", kind: "dir" as const, name: "notes", path: "/notes", worktrees: [] };

test("a session comes with its device and repository, a person with the device", async () => {
  await using stack = new AsyncDisposableStack();
  const { db } = stack.use(await openSchemaDatabase({ localOnly: true }));
  await db.query("insert into devices (id, name, platform, version, created_at, updated_at) values ('mac', 'Mac', 'macos', 1, $1, $1)", [now.toISOString()]);
  await db.query("insert into nodes (device_id, host_id, version, protocol, install, joined_at, created_at, updated_at) values ('mac', 'host-1', '1.0.0', 1, 'direct', $1, $1, $1)", [
    now.toISOString(),
  ]);
  await replaceWorkspaces(db, "mac", [shop, local, notes], now);
  const session = async (id: string, workspace: string | null, worktree: string | null) => {
    await db.query(
      `insert into sessions (id, node_device_id, created_by, workspace_id, worktree_id, opened_at, created_at, updated_at)
       values ($1, 'mac', '{"kind":"device","device":"mac"}', $2, $3, $4, $4, $4)`,
      [id, workspace, worktree, now.toISOString()],
    );
    return toolCaller(db, { kind: "agent", session: id });
  };
  expect(await session("s1", "ws-shop", "tree-1")).toEqual({ session: "s1", device: "Mac", repo: { id: "git.example/ada/shop", name: "shop" } });
  expect(await session("s2", null, "tree-2")).toEqual({ session: "s2", device: "Mac", repo: { id: "ws-local", name: "local" } });
  expect(await session("s3", "ws-notes", null)).toEqual({ session: "s3", device: "Mac" });
  expect(await toolCaller(db, { kind: "device", device: "mac" })).toEqual({ device: "Mac" });
  expect(await toolCaller(db, { kind: "agent", session: "gone" })).toEqual({});
  expect(await toolCaller(db, { kind: "system" })).toEqual({});
});
