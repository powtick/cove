# Terminal plane

The terminal plane carries the bytes between the agent's terminal program and its terminal to any number of clients at once. Each client that attaches gets a channel of its own on its connection and a full picture of the screen, then the live output. Clients may also type into the terminal and resize it. Because all of them share one terminal with the person who may sit at the local window, the bridge applies a few shared rules: the local user goes first, one party decides the size, dropped input is reported and never sent again, and exactly one party answers each terminal query. This document covers channels, attaching and detaching, the picture on attach, the size and `resize_policy`, input arbitration and numbering, and who answers terminal queries. The frame format is in [wire.md](wire.md#frames).

Related: [wire.md](wire.md) · [sessions.md](sessions.md) · [timeline.md](timeline.md) · [sync.md](sync.md) · [input.md](input.md) · [interactions.md](interactions.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Types

The types are zod schemas; their JSON Schema is in [`schema/`](../../schema/).

| Type | Schema file | What it is |
| --- | --- | --- |
| `TerminalInfo` | `packages/protocol/src/event.ts` | How a client reaches a session's terminal: channel, writable, size, controller |
| `Controller` | `packages/protocol/src/event.ts` | Who decides the size |
| `TerminalState` | `packages/protocol/src/event.ts` | Parameters of `terminal/state` |
| `TerminalInputDropped` | `packages/protocol/src/event.ts` | Parameters of `terminal/input_dropped` |
| `TerminalSpec` | `packages/bridge/src/types.ts` | The terminal a session runs in, as the product describes it to the bridge |
| `TerminalQuirks` | `packages/adapter/src/terminal.ts` | Which terminal queries the product's emulator answers |

| Method, notification or frame | Capability | Result |
| --- | --- | --- |
| `session/subscribe { terminal: true }` | [`terminal.view@1`](../capabilities/terminal.view@1.yaml) | `SubscribeResult` with `terminal` ([sync.md](sync.md)) |
| `terminal/attach` | [`terminal.view@1`](../capabilities/terminal.view@1.yaml) | `TerminalInfo` |
| `terminal/detach` | none | `{}` |
| `terminal/take_control` | [`terminal.input@1`](../capabilities/terminal.input@1.yaml) | `TerminalInfo` |
| `terminal/resize` | [`terminal.input@1`](../capabilities/terminal.input@1.yaml) | `{}` |
| `terminal/state` (notification) | [`terminal.view@1`](../capabilities/terminal.view@1.yaml) | `TerminalState` |
| `terminal/input_dropped` (notification) | [`terminal.input@1`](../capabilities/terminal.input@1.yaml) | `TerminalInputDropped` |
| frame kind `2`: terminal output | [`terminal.view@1`](../capabilities/terminal.view@1.yaml) | bridge to client |
| frame kind `3`: terminal input | [`terminal.input@1`](../capabilities/terminal.input@1.yaml) | client to bridge |

The built-in `shell` adapter, a plain terminal without an agent, declares only these two capabilities; every rule here applies to it too.

## Channels, attaching and detaching

A client attaches to a session's terminal with `session/subscribe { terminal: true }`, or later with `terminal/attach { session }`. `terminal/take_control` attaches a client that is not attached yet; its answer names the channel before the picture comes on it. The answer is a `TerminalInfo`:

- `channel`: the channel of this connection that carries the terminal's frames.
- `writable`: the terminal can be typed into: the bridge holds a writable terminal and the agent process is running. It describes the agent's side only; it is the same for every connection.
- `cols`, `rows`: the terminal's current size.
- `controller`: who decides the size now: `{ kind: "local" }` (the product's local window, someone at this machine), `{ kind: "client", conn }` (a remote client that took control; `conn` is the connection id from `initialize`), or `{ kind: "none" }`. A kind a client does not know counts as `none`.

Rules:

- Every attach gets a new channel. After a detach the channel is void, and it is never reused within the connection ([wire.md](wire.md#frames)).
- Attaching again to the same session detaches the old channel first. Subscribing to the session again, or `session/unsubscribe`, detaches the terminal too.
- `terminal/detach { session }` stops the terminal frames; the session's events keep coming. A phone that switches from its terminal view to its chat view detaches, to save the traffic of the terminal output.
- On a session that has no terminal, `terminal/attach` gives `no_terminal`, and `session/subscribe { terminal: true }` answers without `terminal`.
- When the agent process exits, clients stay attached and keep the last picture; input is refused from then on.

## The picture on attach

- Right after the answer that names the channel, the bridge sends a complete picture in frames of kind `2`. Live output follows it.
- The picture starts with a full reset (`ESC c`), then replays the terminal modes the program set: bracketed paste, application cursor keys, the alternate screen, mouse reporting and the Kitty keyboard flags. A client resets its own emulator and then draws the picture.
- What follows depends on what the product gives the bridge ([bridge.md](../bridge.md#terminal-pictures)):
  - A product that runs a full emulator for the terminal may draw the picture itself: the scrollback, both screens, colors and styles, the cursor and the modes, at the output it has given the bridge so far.
  - Otherwise, when the product feeds the bridge screen snapshots, the picture redraws the latest screen from scratch, without colors or scrollback.
  - Otherwise it clears the screen and replays the recent output, at most `terminal_replay_bytes` (default 64 KiB), starting at the beginning of a line when it does not reach back to the start of the output. A product may ask for this replay even when it feeds screen snapshots, for the colors.
- The terminal stream is **not resumed**. A client that reconnects attaches again and gets a new picture.
- When a client falls behind (more than `terminal_high_water` bytes, default 1 MiB, in flight to it), the bridge stops sending it output. Once the client's transport has taken everything sent so far (the product reports `client_drained`), the bridge sends it a new picture. The picture replaces what the client had; nothing is stitched together.

## Size: who decides

A terminal has one size. The bridge setting `resize_policy` decides who sets it.

**`local_first`** (the default; for a product that shows the terminal in a local window, `TerminalSpec.local_view`):

- The local window's size is the real one. The product reports it with the `terminal_view_resized` input, whether or not the local side is the controller.
- The local side starts as the controller, and the terminal follows the window.
- A remote client calls `terminal/take_control`; only then may it call `terminal/resize`.
- As soon as someone types at the local terminal, control goes back to the local side, and the terminal goes back to the size the window last reported.
- When the controlling client detaches or disconnects, control goes back to the local side.

**`controller`** (for a product without a local window):

- The last client that acted on purpose decides: by `terminal/take_control`, by typing (an input frame that was written), or by `terminal/resize`. Answers to terminal queries and getting focus are not acts on purpose.
- When the controlling client detaches or disconnects, nobody controls (`none`).

Methods:

- `terminal/take_control { session, cols?, rows?, display? }` makes the client the controller and, with `cols` and `rows`, resizes at once. The answer is a `TerminalInfo`. It is refused only while the local user types (within `local_input_hold_ms`), with `not_controller`.
- `terminal/resize { session, cols, rows, display? }` is allowed only for the controller; others get `not_controller`. Under `controller` it makes the client the controller, unless the local user is typing.
- Both accept `display: { fg, bg, cursor, cell }`. The three colors are `#rrggbb` strings. The cell is `[width, height]` in positive integer device pixels. Only a successful request updates the display, even if the grid size is unchanged. Omitting it keeps the current display.
- Both give `no_terminal` on a session without a terminal.
- `terminal/state { channel, cols, rows, controller }` goes to every attached client whenever the size or the controller changes. `channel` is that client's own channel.

A client without control shows the terminal at its current size (scaled or scrolled) and sends no resize. agy redraws its whole screen and clears its scrollback on every resize, so resizing should be rare.

## Input: arbitration, numbering and dropped input

- **The local user goes first.** After the product reports a local keystroke (the `local_input` input), remote input frames are dropped for `local_input_hold_ms` (default 1500). The bridge's own step machines wait until the local user stops; after `local_input_max_wait_ms` (default 10 000) they give up with `local_input`.
- Remote clients do not exclude each other: any attached client may type. Control decides the size and display. Which connections may type is the product's decision, by the method category `terminal.write` ([wire.md](wire.md#method-categories)).
- Input frames (kind `3`) are numbered implicitly per connection and channel: from 1, one up per frame, for the whole life of the channel. The number is not on the wire.
- A frame that does not reach the terminal is reported to the client that sent it: `terminal/input_dropped { channel, from, to, reason }` names the first and last dropped frame. Reasons (open): `local_input` (the local user is typing), `not_writable` (the terminal cannot be typed into, or the session does not offer `terminal.input@1`, as for an agent version nobody tested), `session_exited` (the agent process ended).
- Writes to a terminal cannot be replayed safely. A client **never sends terminal input again**, not after a drop and not after a reconnect (invariant 4 in [overview.md](../overview.md#invariants)).
- The bridge's step machines (typing prompts, answering dialogs) do not use input frames. They are held back by the local user too, but they wait instead of being dropped.
- When someone types at the local terminal, or a client's input frame is written, every subscriber that declared `session.status@1` gets `SessionStatus.typing` (`{ where: "local" }`, or `{ where: "remote", conn }`), also when it is not attached to the terminal. It becomes `null` after `local_input_hold_ms` without typing.

## Terminal queries: who answers

Agents send terminal queries: primary device attributes (DA1), the cursor position, colors, the Kitty keyboard state, the OSC 7501 probe. Each query must have exactly one answerer. A second answer arrives at the agent as user input; Claude Code's input box, for example, would show a stray `u`.

- **The product's terminal emulator answers ordinary queries.** With a local window, that is the window's emulator. Without one, it is a headless emulator the product runs for the terminal (`VtParser.takeReplies()` in `@agent-bridge/term`). Queries such as the cursor position MUST be answered in order with the bytes, at once: Codex asks for the cursor position in its first output. The bridge sees screen snapshots only later, so it cannot answer them.
- **The adapter says which queries not to answer.** `TerminalQuirks.answer` gives, per query kind (`da1`, `da2`, `dsr_cursor`, `xtversion`, `decrqm`, `osc_color`, `kitty_keyboard`), `standard` or `never`; kinds not listed are answered as standard. The product reads it with `terminalQuirks(session)` on the bridge engine and sets up its emulator. Claude Code's Kitty keyboard query, for example, is never answered.
- **Only the bridge answers the OSC 7501 probe** (when the adapter answers probes and the terminal is writable). The product's emulator, the local window's included, MUST filter the probe out and MUST NOT answer it. Within one chunk of output the bridge's answer to the probe goes out before the emulator's answers, because some agents use the DA1 answer to time the probe out: the product hands the output to the bridge first, then writes back its emulator's answers.
- **Remote clients never answer.** Frames of kind `2` are for display only; a client's emulator turns off its automatic answers.
- Nothing is answered while stored bytes are replayed or a picture is drawn.

## Examples

A client attaches to a session it already receives:

```json
{ "jsonrpc": "2.0", "id": 40, "method": "terminal/attach", "params": { "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d" } }
```

```json
{
  "jsonrpc": "2.0",
  "id": 40,
  "result": { "channel": 3, "writable": true, "cols": 120, "rows": 40, "controller": { "kind": "local" } }
}
```

The client takes control of the size:

```json
{
  "jsonrpc": "2.0",
  "id": 41,
  "method": "terminal/take_control",
  "params": { "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d", "cols": 80, "rows": 32 }
}
```

Every attached client is told, each on its own channel:

```json
{
  "jsonrpc": "2.0",
  "method": "terminal/state",
  "params": { "channel": 3, "cols": 80, "rows": 32, "controller": { "kind": "client", "conn": "c-12" } }
}
```

Someone types at the local window while the client sends its 17th and 18th input frames:

```json
{
  "jsonrpc": "2.0",
  "method": "terminal/input_dropped",
  "params": { "channel": 3, "from": 17, "to": 18, "reason": "local_input" }
}
```
