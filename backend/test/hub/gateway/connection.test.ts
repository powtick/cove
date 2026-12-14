// Which terminal channels a client connection may type into (ABP terminal.md, "Channels, attaching and detaching"):
// the gateway forwards input frames only on the channels a successful answer gave the connection.

import { expect, test } from "bun:test";

import { Connection } from "../../../src/hub/gateway/connection.js";

const SESSION = "session-1";
const OTHER = "session-2";

function connection(): Connection {
  const principal = { kind: "client", client: "client-1", device: "device-mac" } as const;
  return new Connection({ id: "conn-1", principal, client_kind: "desktop" }, { send: () => undefined, close: () => undefined });
}

const info = (channel: number) => ({ channel, writable: true, cols: 120, rows: 36, controller: { kind: "none" } });
const held = (conn: Connection) => [...conn.channels.entries()];

test("subscribing with the terminal holds the channel its answer names, as attaching does", () => {
  const conn = connection();
  conn.hold("session/subscribe", SESSION, { session: {}, terminal: info(3) });
  expect(held(conn)).toEqual([[3, SESSION]]);
  expect(conn.subscribed.has(SESSION)).toBe(true);

  // Without a terminal in the answer (the session has none, or it was not asked for), no channel is held.
  conn.hold("session/subscribe", OTHER, { session: {} });
  expect(held(conn)).toEqual([[3, SESSION]]);
});

test("attaching, subscribing again, detaching and unsubscribing let go of the channel held before", () => {
  const conn = connection();
  conn.hold("terminal/attach", OTHER, info(1));
  conn.hold("terminal/attach", SESSION, info(2));
  conn.hold("terminal/attach", SESSION, info(4));
  expect(held(conn)).toEqual([
    [1, OTHER],
    [4, SESSION],
  ]);

  conn.hold("session/subscribe", SESSION, { session: {} });
  expect(held(conn)).toEqual([[1, OTHER]]);

  conn.hold("session/subscribe", SESSION, { session: {}, terminal: info(5) });
  conn.hold("terminal/take_control", SESSION, info(5));
  expect(held(conn)).toEqual([
    [1, OTHER],
    [5, SESSION],
  ]);

  conn.hold("session/unsubscribe", SESSION, {});
  expect(held(conn)).toEqual([[1, OTHER]]);
  expect(conn.subscribed.has(SESSION)).toBe(false);

  conn.hold("terminal/detach", OTHER, {});
  expect(held(conn)).toEqual([]);
});
