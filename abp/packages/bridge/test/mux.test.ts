import { describe, expect, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { screenFromText } from "@agent-bridge/term";
import { FrameDecoder, FrameKind } from "@agent-bridge/wire";

import { type MuxOutput, renderScreen, replayTail, TerminalMux } from "../src/mux.js";

/** Terminal text sent to each client, frames decoded. */
function sent(outputs: readonly MuxOutput[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const o of outputs) {
    if (o.type !== "send") continue;
    for (const frame of new FrameDecoder().push(o.bytes).frames) {
      expect(frame.kind).toBe(FrameKind.TerminalOutput);
      const texts = out[o.conn] ?? [];
      out[o.conn] = texts;
      texts.push(utf8Decode(frame.payload));
    }
  }
  return out;
}

const RESET = "\x1bc";
const CLEAR = "\x1b[0m\x1b[H\x1b[2J";

describe("channels", () => {
  test("channels belong to a connection and are never reused in it", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20 });
    mux.open("s1", { writable: true, cols: 80, rows: 24 });
    mux.open("s2", { writable: true, cols: 80, rows: 24 });
    expect(mux.attach("c1", "s1")?.channel).toBe(1);
    expect(mux.attach("c1", "s2")?.channel).toBe(2);
    expect(mux.attach("c2", "s1")?.channel).toBe(1);
    mux.detach("c1", "s1");
    expect(mux.attach("c1", "s1")?.channel).toBe(3);
    expect(mux.sessionOfChannel("c1", 3)).toBe("s1");
    expect(mux.sessionOfChannel("c1", 1)).toBeUndefined();
    expect(mux.sessionOfChannel("c2", 1)).toBe("s1");
    // Attaching again without detaching moves the client to a new channel; the old one is gone.
    expect(mux.attach("c1", "s1")?.channel).toBe(4);
    expect([mux.sessionOfChannel("c1", 3), mux.sessionOfChannel("c1", 4)]).toEqual([undefined, "s1"]);
    // Closing a terminal and a client going away forget their channels.
    mux.close("s1");
    expect([mux.sessionOfChannel("c1", 4), mux.sessionOfChannel("c2", 1), mux.sessionOfChannel("c1", 2)]).toEqual([undefined, undefined, "s2"]);
    mux.disconnect("c1");
    expect(mux.sessionOfChannel("c1", 2)).toBeUndefined();
    expect(mux.attach("c1", "s2")?.channel).toBe(1);
  });

  test("output goes to every attached client, split at the frame limit", () => {
    const mux = new TerminalMux({ maxFramePayload: 4 });
    mux.open("s1", { writable: true, cols: 80, rows: 24 });
    mux.attach("c1", "s1");
    mux.attach("c2", "s1");
    expect(sent(mux.output("s1", utf8Encode("hello")))).toEqual({ c1: ["hell", "o"], c2: ["hell", "o"] });
    mux.disconnect("c1");
    expect(sent(mux.output("s1", utf8Encode("x")))).toEqual({ c2: ["x"] });
  });
});

describe("initial picture", () => {
  test("a reset and the program's modes first, then the output so far, or the screen once there is one", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20 });
    mux.open("s1", { writable: true, cols: 20, rows: 3 });
    mux.output("s1", utf8Encode("\x1b[?2004h$ ls\r\na  b\r\n"));
    expect(sent(mux.attach("c2", "s1")!.picture)).toEqual({ c2: [`${RESET}\x1b[?2004h${CLEAR}\x1b[?2004h$ ls\r\na  b\r\n`] });
    const screen = { ...screenFromText(20, 3, "$ ls\na  b\n$"), cursor: { row: 2, col: 2 }, title: "shell" };
    mux.screen("s1", screen);
    expect(sent(mux.attach("c3", "s1")!.picture)).toEqual({ c3: [`${RESET}\x1b[?2004h${utf8Decode(renderScreen(screen))}`] });
  });

  test("replay pictureMode preserves ANSI colors and scrollback even when screen snapshots are present", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, replayBytes: 64, pictureMode: "replay" });
    mux.open("s1", { writable: true, cols: 20, rows: 3 });
    mux.output("s1", utf8Encode("\x1b[38;2;100;180;255mhello\x1b[0m\r\nworld\r\n"));
    mux.screen("s1", screenFromText(20, 3, "hello\nworld"));
    expect(sent(mux.attach("c1", "s1")!.picture)).toEqual({ c1: [`${RESET}\x1b[38;2;100;180;255mhello\x1b[0m\r\nworld\r\n`] });

    // Once output exceeds replayBytes, active modes are replayed before the trimmed tail.
    mux.output("s1", utf8Encode("\x1b[?2004h"));
    mux.output("s1", utf8Encode(`${"a".repeat(40)}\n${"b".repeat(40)}\n\x1b[32mok\x1b[0m`));
    const trimmed = sent(mux.attach("c2", "s1")!.picture).c2!.join("");
    expect(trimmed.startsWith(`${RESET}\x1b[?2004h${CLEAR}`)).toBe(true);
    expect(trimmed).toContain("\x1b[32mok\x1b[0m");

    // Without buffered output bytes, replay mode still falls back to the screen snapshot.
    mux.open("s2", { writable: true, cols: 20, rows: 3 });
    const screen = screenFromText(20, 3, "snapshot only");
    mux.screen("s2", screen);
    expect(sent(mux.attach("c3", "s2")!.picture)).toEqual({ c3: [`${RESET}${utf8Decode(renderScreen(screen))}`] });
  });

  test("the product's own picture comes first, after the reset and the modes, on attach and after a drain", () => {
    const drawn = new Map<string, string>([["s1", "\x1b[38;2;1;2;3mscrollback\r\n\x1b[?1049h\x1b[Htui"]]);
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, highWater: 8, pictureMode: "replay", draw: (s) => (drawn.has(s) ? utf8Encode(drawn.get(s)!) : undefined) });
    mux.open("s1", { writable: true, cols: 20, rows: 3 });
    mux.output("s1", utf8Encode("\x1b[?2004hraw output"));
    mux.screen("s1", screenFromText(20, 3, "snapshot"));
    expect(sent(mux.attach("c1", "s1")!.picture)).toEqual({ c1: [`${RESET}\x1b[?2004h${drawn.get("s1")}`] });
    // Behind on output, the client gets the product's picture again once it drains.
    expect(sent(mux.output("s1", utf8Encode("more than eight bytes")))).toEqual({});
    drawn.set("s1", "now");
    expect(sent(mux.drained("c1"))).toEqual({ c1: [`${RESET}\x1b[?2004hnow`] });
    // Nothing drawn for this session: the picture mode decides.
    drawn.delete("s1");
    expect(sent(mux.attach("c2", "s1")!.picture).c2!.join("")).toContain("raw output");
  });

  test("screens on the alternate screen and with a hidden cursor are drawn as such", () => {
    const text = utf8Decode(renderScreen({ ...screenFromText(4, 1, "full"), alt_screen: true, cursor: { row: 0, col: 0, visible: false } }));
    expect(text).toBe("\x1b[0m\x1b[?1049h\x1b[H\x1b[2J\x1b[1;1Hfull\x1b[1;1H\x1b[?25l");
  });

  test("output kept for the picture is bounded and starts on a line once it was cut", () => {
    expect(utf8Decode(replayTail(utf8Encode("one\ntwo"), 100, true))).toBe(`${CLEAR}one\ntwo`);
    expect(utf8Decode(replayTail(utf8Encode("one\ntwo\nthree"), 9, true))).toBe(`${CLEAR}three`);
    expect(utf8Decode(replayTail(utf8Encode("\x1b[1mtail\nok"), 100, false))).toBe(`${CLEAR}ok`);
  });
});

describe("backpressure", () => {
  test("a client that falls behind skips output, then gets a fresh picture once it drains", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, highWater: 200 });
    mux.open("s1", { writable: true, cols: 20, rows: 3 });
    const slowPicture = mux.attach("slow", "s1")!.picture;
    const fastPicture = mux.attach("fast", "s1")!.picture;
    expect(slowPicture.length + fastPicture.length).toBe(2);
    mux.drained("slow");
    mux.drained("fast");
    const line = `${"x".repeat(79)}\n`; // 80 bytes
    expect(sent(mux.output("s1", utf8Encode(line)))).toEqual({ slow: [line], fast: [line] });
    expect(sent(mux.output("s1", utf8Encode(line)))).toEqual({ slow: [line], fast: [line] });
    mux.drained("fast");
    expect(sent(mux.output("s1", utf8Encode(line)))).toEqual({ fast: [line] });
    mux.screen("s1", screenFromText(20, 3, "done"));
    const resync = sent(mux.drained("slow")).slow!;
    expect(resync[0]!.endsWith(utf8Decode(renderScreen(screenFromText(20, 3, "done"))))).toBe(true);
  });
});

describe("input", () => {
  test("frames are numbered per channel; dropped while the local user types or when read-only or exited", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, localHoldMs: 1500 });
    mux.open("rw", { writable: true, cols: 20, rows: 3 });
    mux.open("ro", { writable: false, cols: 20, rows: 3 });
    const keys = utf8Encode("ls\r");
    const rw = mux.attach("c1", "rw")!.channel;
    const ro = mux.attach("c1", "ro")!.channel;
    expect(mux.input("c1", rw, keys, 0)).toEqual([{ type: "write", session: "rw", conn: "c1", bytes: keys }]);
    mux.localInput("rw", 1_000);
    expect(mux.localActive("rw", 2_499)).toBe(true);
    expect(mux.input("c1", rw, keys, 2_000)).toEqual([{ type: "dropped", session: "rw", conn: "c1", channel: rw, frame: 2, reason: "local_input" }]);
    expect(mux.input("c1", rw, keys, 2_500)).toEqual([{ type: "write", session: "rw", conn: "c1", bytes: keys }]);
    expect(mux.input("c1", ro, keys, 0)).toEqual([{ type: "dropped", session: "ro", conn: "c1", channel: ro, frame: 1, reason: "not_writable" }]);
    mux.exited("rw");
    expect(mux.input("c1", rw, keys, 9_000)[0]).toMatchObject({ type: "dropped", frame: 4, reason: "session_exited" });
  });
});

describe("size", () => {
  test("display follows size control even with no grid change and never forces a resize", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20 });
    mux.open("s", { writable: true, cols: 80, rows: 24, localView: true });
    const display = { fg: "#010203", bg: "#ffffff", cursor: "#000000", cell: [10, 20] as [number, number] };
    expect(mux.takeControl("c", "s", { display }, 0)).toEqual([{ type: "display", session: "s", display }]);
    expect(mux.clientResize("other", "s", 80, 24, 1, display)).toBe("not_controller");
    const changed = { ...display, bg: "#123456" };
    expect(mux.clientResize("c", "s", 80, 24, 2, changed)).toEqual([{ type: "display", session: "s", display: changed }]);
    expect(mux.clientResize("c", "s", 90, 25, 3)).toEqual([{ type: "resize", session: "s", cols: 90, rows: 25 }]);
    mux.localInput("s", 4);
    expect(mux.takeControl("other", "s", { display }, 5)).toBe("not_controller");
  });

  test("local first: the local window decides until a client takes control; a local keystroke takes it back", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, resizePolicy: "local_first" });
    mux.open("s1", { writable: true, cols: 80, rows: 24, localView: true });
    mux.attach("c1", "s1");
    expect(mux.terminal("s1")?.controller).toEqual({ kind: "local" });
    expect(mux.clientResize("c1", "s1", 100, 30, 0)).toBe("not_controller");
    const taken = mux.takeControl("c1", "s1", { cols: 100, rows: 30 }, 0);
    expect(taken).toContainEqual({ type: "resize", session: "s1", cols: 100, rows: 30 });
    mux.ptyResized("s1", 100, 30);
    expect(mux.localInput("s1", 10)).toContainEqual({ type: "resize", session: "s1", cols: 80, rows: 24 });
    expect(mux.terminal("s1")?.controller).toEqual({ kind: "local" });
    expect(mux.takeControl("c1", "s1", {}, 20)).toBe("not_controller");
  });

  test("a controller that detaches gives control back like one that disconnects: local size restored, attached clients told", () => {
    for (const leave of ["detach", "disconnect"] as const) {
      const mux = new TerminalMux({ maxFramePayload: 1 << 20, resizePolicy: "local_first" });
      mux.open("s1", { writable: true, cols: 80, rows: 24, localView: true });
      mux.attach("c1", "s1");
      const watcher = mux.attach("c2", "s1")!.channel;
      mux.takeControl("c1", "s1", { cols: 100, rows: 30 }, 0);
      mux.ptyResized("s1", 100, 30);
      const out = leave === "detach" ? mux.detach("c1", "s1") : mux.disconnect("c1");
      expect(out).toContainEqual({ type: "resize", session: "s1", cols: 80, rows: 24 });
      expect(out).toContainEqual({ type: "state", session: "s1", conn: "c2", channel: watcher, cols: 100, rows: 30, controller: { kind: "local" } });
      expect(mux.terminal("s1")?.controller).toEqual({ kind: "local" });
    }
    // Under `controller` there is no local window to go back to: nobody controls.
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, resizePolicy: "controller" });
    mux.open("s1", { writable: true, cols: 80, rows: 24 });
    mux.attach("c1", "s1");
    mux.takeControl("c1", "s1", {}, 0);
    expect(mux.detach("c1", "s1").filter((o) => o.type === "resize")).toEqual([]);
    expect(mux.terminal("s1")?.controller).toEqual({ kind: "none" });
    // A client that did not control changes nothing.
    expect(mux.detach("c9", "s1")).toEqual([]);
  });

  test("controller policy: the client that last typed or resized decides", () => {
    const mux = new TerminalMux({ maxFramePayload: 1 << 20, resizePolicy: "controller" });
    mux.open("s1", { writable: true, cols: 80, rows: 24 });
    const channel = mux.attach("c1", "s1")!.channel;
    mux.attach("c2", "s1");
    const typed = mux.input("c1", channel, utf8Encode("x"), 0);
    expect(typed.filter((o) => o.type === "state").map((o) => (o.type === "state" ? o.controller : undefined))).toEqual([
      { kind: "client", conn: "c1" },
      { kind: "client", conn: "c1" },
    ]);
    expect(mux.clientResize("c2", "s1", 90, 20, 0)).toContainEqual({ type: "resize", session: "s1", cols: 90, rows: 20 });
    expect(mux.terminal("s1")?.controller).toEqual({ kind: "client", conn: "c2" });
  });
});
