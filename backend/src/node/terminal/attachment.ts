import { concatBytes, type TerminalDisplay } from "@agent-bridge/protocol";
import type { Scheduler } from "../../platform/clock.js";
import type { AttachHandlers, AttachOptions, TerminalAttachment, TerminalHost, TerminalRecord } from "../terminal-hosts/host.js";
import { NodeTerminal } from "./emulator.js";
import type { TerminalSessionRecord } from "./records.js";
import { type ExitFacts, sameProgram, type TerminalSessionCallbacks } from "./session-types.js";

export interface LiveTerminal {
  writes: Promise<void>;
  readonly session: string;
  record: TerminalSessionRecord;
  /** A foreground agent can temporarily use the shell's stream and emulator. */
  foreground?: TerminalSessionRecord;
  screen: NodeTerminal;
  display: TerminalDisplay;
  attachment: TerminalAttachment | undefined;
  /** The first attach is still under way. */
  opening: boolean;
  /** The stream was open until the program ended, so the screen has all its output. */
  complete: boolean;
  alive: boolean;
  /** The program ended; the session closes once its stream does (or at once when there is no stream). */
  exit: ExitFacts | undefined;
  finished: boolean;
  readonly pendingInput: Uint8Array[];
  /** Settles once the exit was handled (`onExited` and what it returned). */
  readonly exited: ReturnType<typeof Promise.withResolvers<void>>;
}

export function activeRecord(live: LiveTerminal): TerminalSessionRecord {
  return live.foreground ?? live.record;
}

export function liveTerminal(record: TerminalSessionRecord, host: TerminalRecord, fallback: TerminalDisplay): LiveTerminal {
  return {
    session: record.session,
    record,
    screen: new NodeTerminal(host.cols, host.rows),
    display: record.display ?? fallback,
    alive: true,
    attachment: undefined,
    opening: true,
    complete: false,
    exit: undefined,
    finished: false,
    pendingInput: [],
    exited: Promise.withResolvers(),
    writes: Promise.resolve(),
  };
}

interface PaintOptions {
  readonly scheduler: Scheduler;
  readonly callbacks: TerminalSessionCallbacks;
  readonly onClosed: AttachHandlers["onClosed"];
  readonly mode: "launch" | "reattach";
}

/**
 * Attaches and parses the host's initial picture without replying to its queries. Forward that paint
 * as output only on launch. Live bytes and completed frames follow in parser order.
 * Input queued while no stream was open is written as soon as this one is.
 */
export async function attachAndPaint(
  host: TerminalHost,
  live: LiveTerminal,
  screen: NodeTerminal,
  { scheduler, callbacks, onClosed, mode }: PaintOptions,
): Promise<{ readonly attachment: TerminalAttachment; readonly firstScreen: Uint8Array }> {
  const collected: Uint8Array[] = [];
  const ref: { current?: TerminalAttachment } = {};
  let painting = true;
  const handlers: AttachHandlers = {
    onOutput: (bytes) => {
      if (painting) {
        collected.push(new Uint8Array(bytes));
        screen.feed(bytes);
        return;
      }
      screen.feed(bytes, () => callbacks.onOutput?.(activeRecord(live).session, bytes, screen.cols));
    },
    onClosed: (info) => {
      if (live.attachment === ref.current) live.attachment = undefined;
      onClosed(info);
    },
  };
  const options: AttachOptions = { cols: screen.cols, rows: screen.rows, display: live.display };
  screen.setDisplay(live.display);
  const attachment = await host.attach(live.record.terminal, options, handlers);
  if (live.display !== options.display) {
    attachment.display?.(live.display);
    screen.setDisplay(live.display);
  }
  painting = false;
  ref.current = attachment;
  live.attachment = attachment;
  live.opening = false;
  const firstScreen = concatBytes(...collected);
  // Finish the paint in the parser queue. A live chunk can be parsed before an awaiting caller resumes.
  await new Promise<void>((resolve) => {
    screen.after(() => {
      screen.takeReplies();
      screen.watchFrames(scheduler, (snapshot) => callbacks.onSnapshot?.(activeRecord(live).session, snapshot));
      if (screen !== live.screen) {
        live.screen.dispose();
        live.screen = screen;
        screen.setDisplay(live.display);
        callbacks.onModes?.(activeRecord(live).session, screen.modeBytes("existing"));
        screen.publishFrame();
      } else if (mode === "launch" && firstScreen.length > 0) {
        callbacks.onOutput?.(live.session, firstScreen, screen.cols);
        screen.publishFrame();
      }
      resolve();
    });
  });
  return { attachment, firstScreen };
}

/** Serializes external writes with the foreground check. A disconnected stream queues bytes for its next verified attachment. */
export function writeInput(host: TerminalHost, live: LiveTerminal, bytes: Uint8Array, ended: () => void): Promise<void> | void {
  const record = activeRecord(live);
  const writeOrQueue = () => {
    if (live.attachment) live.attachment.write(bytes);
    else live.pendingInput.push(new Uint8Array(bytes));
  };
  if (record.foreground_pid === undefined || !live.attachment) return writeOrQueue();
  const send = async () => {
    if (!live.alive || activeRecord(live).session !== record.session) return;
    const current = await host.inspect?.(record.terminal);
    if (!live.alive || activeRecord(live).session !== record.session) return;
    if (current && sameProgram(record, current)) writeOrQueue();
    else ended();
  };
  live.writes = live.writes.then(send, send);
  return live.writes;
}
