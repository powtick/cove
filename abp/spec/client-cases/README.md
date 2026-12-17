# Client cases

Language-neutral test cases for client engines. Every client implementation (TypeScript in `@agent-bridge/client`, Swift in `AgentBridgeKit`, any other) must pass all of them; the TypeScript engine runs them in CI through `runClientCase` in `@agent-bridge/conformance`, the Swift engine through `ClientCaseRunner` in the package's tests.

Each file is one case: bytes go in, outputs and state come out.

```json
{
  "description": "What the case checks.",
  "config": { "request_timeout_ms": 100, "capabilities": { "stream.delta@1": {} } },
  "steps": [
    { "do": "command", "command": { "method": "session/subscribe", "params": { "session": "s1" } }, "expect": [ … ] },
    { "do": "receive", "frames": [ { "kind": 1, "json": { … } } ], "chunk": 1, "expect": [ … ] },
    { "do": "receive_hex", "hex": "2a01000000000000", "expect": [ … ] },
    { "do": "tick", "now_ms": 1100, "expect": [ … ] },
    { "do": "terminal_input", "channel": 3, "text": "y", "expect": [ … ] }
  ],
  "sessions": { "s1": { …snapshot… }, "s2": null },
  "terminals": { "s1": 3, "s2": null }
}
```

`config` sets up the engine: `request_timeout_ms` (default 30 000), `max_frame_payload` (default 16 MiB), and `capabilities`, the client capabilities it declares in `initialize`.

## Steps

| `do` | Feeds the engine |
| --- | --- |
| `command` | a client request `{ method, params }`; request ids start at 1 and increase by 1 |
| `request` | any JSON-RPC request `{ method, params? }`, including extension methods (`_<ns>/<method>`) |
| `receive` | frames from the bridge, encoded with the 8-byte header; `chunk` feeds the bytes that many at a time |
| `receive_hex` | raw bytes from the bridge, for broken streams |
| `tick` | the current time in milliseconds |
| `terminal_input` | terminal input to send on a channel |

A frame is spelled out as `{ "kind", "channel", "json" | "text" | "hex" }` (`channel` defaults to 0). `json` payloads are compared as JSON, not as bytes, so key order does not matter.

## Outputs

`expect` lists every output of the step, in order:

| Output | JSON form |
| --- | --- |
| bytes to send | `{ "type": "send", "request"?: id, "frames": [frame…] }` (`request` when the bytes carry a request) |
| a response | `{ "type": "response", "request": id, "result": … }` or `{ …, "error": { "code", "message", "data"? } }` |
| a timeout | `{ "type": "timed_out", "request": id }` (a late response is then ignored) |
| a pending input removed after failure or cancellation | `{ "type": "input_closed", "session": id, "input": PendingInput }` |
| a changed snapshot | `{ "type": "session_changed", "session": id }` |
| subscribe again | `{ "type": "resync", "session": id, "reason": r, "after"?: { "epoch", "seq" } }`: with `after` to replay missed events, without it for a new snapshot; `reason` is one of the reset reasons (`gap`, `epoch_changed`, `rewound`, …) |
| a replay finished | `{ "type": "synced", "session": id }` |
| transient status changed | `{ "type": "status", "session": id }` |
| streamed text changed | `{ "type": "stream", "session": id, "item": id }` |
| the session list changed | `{ "type": "list_changed" }` |
| list the sessions again | `{ "type": "list_reset" }` |
| an upstream host changed | `{ "type": "host_changed", "host": { "id", "status", … } }` |
| an extension notification (`_<ns>/<method>`) | `{ "type": "notification", "method": "_<ns>/…", "params"?: … }` |
| terminal output | `{ "type": "terminal", "channel": n, "text": "…" }` |
| terminal state | `{ "type": "terminal_state", "state": { "channel", "cols", "rows", "controller", … } }` |
| remote input not written | `{ "type": "input_dropped", "dropped": { "channel", "from", "to", "reason" } }` |
| malformed input | `{ "type": "protocol_error" }` (the message is implementation-specific and not compared) |
| a broken stream | `{ "type": "fatal", "error": { "kind": "version", "version": n } }` or `{ "kind": "too_large", "len", "max" }` |

`sessions` gives the final snapshot of each listed session as JSON, or `null` when the engine must hold none. `terminals` gives the final terminal channel of each listed session (named by the answer to `session/subscribe { terminal: true }`, `terminal/attach` or `terminal/take_control`), or `null` when it is not attached.

After every step the runner also checks two invariants: an input never shows up twice (by id, among pending inputs and delivered user messages), and an interaction that is over never becomes pending again. The third, that the same snapshot and events give the same state, is checked through the final snapshots.

## Writing cases

[`tools/fixtures/client-cases.ts`](../../tools/fixtures/client-cases.ts) writes the cases. Each case is written there as its steps and a check of what it is about; the script runs the steps through the TypeScript `ClientEngine`, fills in `expect` and `sessions` from what the engine did, runs the check, and writes the file:

```sh
bun tools/fixtures/client-cases.ts
```

Review the diff of the written files: it is what every other client engine will be held to. `broken-stream-is-fatal.json` and `terminal-output-split-input.json` use `receive_hex` and `chunk`, which the script does not write; they are kept by hand.
