import { describe, expect, test } from "bun:test";
import { PageInbox } from "../src/main/page-inbox";

describe("what the main process hands the window's page (cove:// links, clicked notifications)", () => {
  test("waits for a page that has loaded, then goes at once", () => {
    const inbox = new PageInbox();
    const sent: [string, unknown][] = [];
    inbox.post("open-notice", 1);
    expect(sent).toEqual([]);
    inbox.loaded((channel, value) => sent.push([channel, value]));
    inbox.post("open-url", 2);
    expect(sent).toEqual([
      ["open-notice", 1],
      ["open-url", 2],
    ]);
  });

  test("a reload, or a window closed and opened again: what comes meanwhile goes to the next page, once", () => {
    const inbox = new PageInbox();
    const first: unknown[] = [];
    inbox.loaded((_channel, value) => first.push(value));
    inbox.unloaded();
    inbox.post("open-notice", 1);
    const second: unknown[] = [];
    inbox.loaded((_channel, value) => second.push(value));
    inbox.unloaded();
    const third: unknown[] = [];
    inbox.loaded((_channel, value) => third.push(value));
    expect([first, second, third]).toEqual([[], [1], []]);
  });
});
