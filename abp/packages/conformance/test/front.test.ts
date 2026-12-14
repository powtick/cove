/**
 * What every client connection goes through, on the bridge and on the
 * aggregator alike: the errors before a request reaches a method, the
 * `initialize` handshake, `ping` and keeping the connection alive. The
 * frames are pinned byte for byte, and the two engines must send the same.
 */
import { describe, expect, test } from "bun:test";
import { AggregatorEngine, type AggregatorOutput } from "@agent-bridge/aggregator";
import { BridgeEngine, type BridgeOutput } from "@agent-bridge/bridge";
import { PROTOCOL_VERSION, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { encodeFrame, FrameDecoder, FrameKind } from "@agent-bridge/wire";

type Out = BridgeOutput | AggregatorOutput;

/** One engine behind a uniform face: connect, send bytes, let time pass. */
interface Engine {
  readonly name: string;
  connect(conn: string, nowMs: number): Out[];
  bytes(conn: string, bytes: Uint8Array, nowMs: number): Out[];
  tick(nowMs: number): Out[];
}

const PING = { interval: 1_000, timeout: 5_000 };

function bridge(): Engine {
  const engine = new BridgeEngine({ server: { name: "t" }, hook_token: "t", home: "/path/to/user", adapters: [], ping_interval_ms: PING.interval, ping_timeout_ms: PING.timeout });
  return {
    name: "bridge",
    connect: (conn, nowMs) => engine.handle({ type: "client_connected", conn, now_ms: nowMs }),
    bytes: (conn, bytes, nowMs) => engine.handle({ type: "client_bytes", conn, bytes, now_ms: nowMs }),
    tick: (nowMs) => engine.handle({ type: "tick", now_ms: nowMs }),
  };
}

function aggregator(): Engine {
  const engine = new AggregatorEngine({ server: { name: "t" }, pingIntervalMs: PING.interval, pingTimeoutMs: PING.timeout });
  return {
    name: "aggregator",
    connect: (conn, nowMs) => engine.handle({ type: "client_connected", conn, nowMs }),
    bytes: (conn, bytes, nowMs) => engine.handle({ type: "client_bytes", conn, bytes, nowMs }),
    tick: (nowMs) => engine.handle({ type: "tick", nowMs }),
  };
}

const rpc = (text: string) => encodeFrame(FrameKind.Rpc, 0, utf8Encode(text));

/** What a client got: each frame's JSON text, and closes. */
function seen(outputs: readonly Out[]): string[] {
  const got: string[] = [];
  for (const o of outputs) {
    if (o.type === "client_send") {
      const { frames } = new FrameDecoder().push(o.bytes);
      for (const f of frames) got.push(f.kind === FrameKind.Rpc ? utf8Decode(f.payload) : `frame ${f.kind}`);
    } else if (o.type === "client_close") {
      got.push(`close: ${o.reason}`);
    }
  }
  return got;
}

const INIT = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocol_versions":["${PROTOCOL_VERSION}"],"client":{"name":"c"}}}`;

/** Requests before `initialize`, and what comes back, the same from both engines. */
const BEFORE_INIT: [string, string, string[]][] = [
  ["JSON that is not JSON-RPC", '{"hello":1}', ['{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"missing or wrong `jsonrpc` version","data":{"name":"invalid_request"}}}']],
  ["a batch", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', ['{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"batches are not supported","data":{"name":"batch_not_supported"}}}']],
  ["a method ABP does not define", '{"jsonrpc":"2.0","id":2,"method":"nope"}', ['{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"unknown method nope","data":{"name":"method_not_found"}}}']],
  [
    "a method before initialize",
    '{"jsonrpc":"2.0","id":3,"method":"sessions/list"}',
    ['{"jsonrpc":"2.0","id":3,"error":{"code":-32001,"message":"initialize first","data":{"name":"not_initialized"}}}'],
  ],
  [
    "an extension method before initialize",
    '{"jsonrpc":"2.0","id":4,"method":"_x/y","params":{}}',
    ['{"jsonrpc":"2.0","id":4,"error":{"code":-32001,"message":"initialize first","data":{"name":"not_initialized"}}}'],
  ],
  ["ping before initialize", '{"jsonrpc":"2.0","id":"p","method":"ping"}', ['{"jsonrpc":"2.0","id":"p","result":{}}']],
  ["a notification", '{"jsonrpc":"2.0","method":"sessions/list"}', []],
  ["a response to nothing", '{"jsonrpc":"2.0","id":9,"result":{}}', []],
  [
    "no common protocol version",
    '{"jsonrpc":"2.0","id":5,"method":"initialize","params":{"protocol_versions":["9.9"],"client":{"name":"c"}}}',
    [`{"jsonrpc":"2.0","id":5,"error":{"code":-32007,"message":"no common protocol version","data":{"name":"unsupported_version","supported":["${PROTOCOL_VERSION}"]}}}`],
  ],
];

/** Errors whose message is the runtime's or zod's text: the frame around it is pinned, and both engines send the same. */
const WORDED: [string, string, string, string][] = [
  ["a payload that is not JSON", "{not json", '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"', '","data":{"name":"parse_error"}}}'],
  [
    "parameters that do not fit",
    '{"jsonrpc":"2.0","id":6,"method":"initialize","params":{"protocol_versions":"0.1"}}',
    '{"jsonrpc":"2.0","id":6,"error":{"code":-32602,"message":"',
    '","data":{"name":"invalid_params"}}}',
  ],
];

test("both engines word the errors before a method the same", () => {
  const [b, a] = [bridge(), aggregator()];
  b.connect("c1", 0);
  a.connect("c1", 0);
  for (const [what, text, start, end] of WORDED) {
    const got = seen(b.bytes("c1", rpc(text), 0));
    expect(got, what).toHaveLength(1);
    expect(got[0], what).toStartWith(start);
    expect(got[0], what).toEndWith(end);
    expect(seen(a.bytes("c1", rpc(text), 0)), what).toEqual(got);
  }
});

describe.each([bridge, aggregator])("the client front", (make) => {
  test(`${make().name}: errors before a request reaches a method`, () => {
    const engine = make();
    engine.connect("c1", 0);
    for (const [what, text, expected] of BEFORE_INIT) expect(seen(engine.bytes("c1", rpc(text), 0)), what).toEqual(expected);
  });

  test(`${make().name}: initialize, once`, () => {
    const engine = make();
    engine.connect("c1", 0);
    const init = seen(engine.bytes("c1", rpc(INIT), 0));
    expect(init).toHaveLength(1);
    expect(Object.keys(JSON.parse(init[0]!).result)).toEqual(["protocol_version", "server", "capabilities", "connection", "limits"]);
    expect(seen(engine.bytes("c1", rpc(INIT.replace('"id":1', '"id":7')), 0))).toEqual([
      '{"jsonrpc":"2.0","id":7,"error":{"code":-32600,"message":"already initialized","data":{"name":"invalid_request"}}}',
    ]);
  });

  test(`${make().name}: one chunk with several frames, then a broken stream`, () => {
    const engine = make();
    engine.connect("c1", 0);
    const chunk = new Uint8Array([...rpc('{"jsonrpc":"2.0","id":1,"method":"ping"}'), ...rpc('{"jsonrpc":"2.0","id":2,"method":"ping"}'), 0xff, 0, 0, 0, 0, 0, 0, 0]);
    expect(seen(engine.bytes("c1", chunk, 0))).toEqual(['{"jsonrpc":"2.0","id":1,"result":{}}', '{"jsonrpc":"2.0","id":2,"result":{}}', "close: broken stream: version"]);
  });

  test(`${make().name}: an idle client is pinged, a silent one closed`, () => {
    const engine = make();
    engine.connect("c1", 0);
    engine.bytes("c1", rpc(INIT), 0);
    expect(seen(engine.tick(PING.interval - 1))).toEqual([]);
    expect(seen(engine.tick(PING.interval))).toEqual(['{"jsonrpc":"2.0","id":"ping-1","method":"ping","params":{}}']);
    // One ping at a time; its answer lets the next one go.
    expect(seen(engine.tick(2 * PING.interval))).toEqual([]);
    engine.bytes("c1", rpc('{"jsonrpc":"2.0","id":"ping-1","result":{}}'), 2 * PING.interval);
    expect(seen(engine.tick(3 * PING.interval))).toEqual(['{"jsonrpc":"2.0","id":"ping-2","method":"ping","params":{}}']);
    expect(seen(engine.tick(3 * PING.interval + PING.timeout))).toEqual(["close: ping timeout"]);
    // Gone: bytes from it are not answered.
    expect(seen(engine.bytes("c1", rpc('{"jsonrpc":"2.0","id":1,"method":"ping"}'), 0))).toEqual([]);
  });

  test(`${make().name}: a client that never initialized is not pinged, but is closed when silent`, () => {
    const engine = make();
    engine.connect("c1", 0);
    expect(seen(engine.tick(PING.interval))).toEqual([]);
    expect(seen(engine.tick(PING.timeout))).toEqual(["close: ping timeout"]);
  });
});
