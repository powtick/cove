// What is being written in a domain goes with the domain (detail/drafts.ts): a session's box and the new-session
// page's alike, with the files picked and where the page was left.

import { describe, expect, test } from "bun:test";
import { scoped } from "../src/renderer/src/data/view";
import { agentDraftKey, attached, drafts, dropDrafts, keptPlaces, moveDraft, newDraftKey, putBack, selectOnMount } from "../src/renderer/src/detail/drafts";

describe("leaving a domain", () => {
  test("drops what was written in it, on the new-session page too; another domain's stays", () => {
    const file = { name: "shot.png", size: 3, image: true, url: URL.createObjectURL(new Blob(["png"])) };
    for (const hub of ["hub-a", "hub-b"]) {
      putBack(agentDraftKey(scoped(hub, "session-1"), "agent/1"), "a separate reply", []);
      putBack(scoped(hub, "session-1"), "reply", [file]);
      putBack(newDraftKey(hub), "fix the login", [file]);
      keptPlaces.set(newDraftKey(hub), { target: { machine: scoped(hub, "mini"), repo: "harbor", branch: "main" }, agent: "codex" });
    }
    dropDrafts("hub-a");
    const left = (key: string) => [drafts.has(key), attached.has(key), selectOnMount.has(key), keptPlaces.has(key)];
    expect(left(scoped("hub-a", "session-1"))).toEqual([false, false, false, false]);
    expect(drafts.has(agentDraftKey(scoped("hub-a", "session-1"), "agent/1"))).toBe(false);
    expect(drafts.get(agentDraftKey(scoped("hub-b", "session-1"), "agent/1"))).toBe("a separate reply");
    expect(left(newDraftKey("hub-a"))).toEqual([false, false, false, false]);
    expect(left(scoped("hub-b", "session-1"))).toEqual([true, true, true, false]);
    expect(left(newDraftKey("hub-b"))).toEqual([true, true, true, true]);
  });
});

test("a topic started on a device of another domain takes the text there and leaves the files", () => {
  const [from, to] = ["hub-c", "hub-d"].map((hub) => `${newDraftKey(hub)}:topic`) as [string, string];
  putBack(from, "export the bills", [{ name: "shot.png", size: 3 }]);
  moveDraft(from, to);
  expect([drafts.get(to), attached.has(to)]).toEqual(["export the bills", false]);
  expect([drafts.has(from), attached.has(from)]).toEqual([false, false]);
  moveDraft(from, to);
  expect(drafts.get(to)).toBe("export the bills");
});
