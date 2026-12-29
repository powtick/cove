import { parseKeyPress } from "@agent-bridge/term";
import type { InputStrategy } from "./input.js";
import { IMAGE_MARK, inputMatchText } from "./pieces.js";
import { flat, sendKeys, sequence, strategy, toPresses } from "./steps.js";

/** Only interpret shortcuts in an adapter-recognized footer. */
export function queueShortcut(label: string, fallback: string): string {
  const key = label.trim().toLowerCase().replace("⇧", "shift+").replace("←", "left").replace("↑", "up").replace("⌥", "alt+").replace("⌃", "ctrl+");
  return parseKeyPress(key) ? key : fallback;
}

function draftMatches(visible: string, full: string): boolean {
  return visible === full || (!!visible.match(IMAGE_MARK) && inputMatchText(visible) === inputMatchText(full));
}

export function queueTextMatches(row: string, text: string): boolean {
  const visible = flat(row);
  const full = flat(text);
  if (draftMatches(visible, full)) return true;
  if (/(?:…|\.\.\.)$/.test(visible)) return full.startsWith(visible.replace(/(?:…|\.\.\.)$/, "").trim());
  return false;
}

/** Never clear or submit history recalled by a key racing a dequeue. */
export function recalledDraft(texts: readonly string[], options: { edit?: string; submit?: boolean; clear?: string[] }): InputStrategy {
  const expected = flat(texts.join("\n"));
  let verified = false;
  const check = strategy((obs) => {
    const state = obs.screen_state;
    if (obs.local_active || state?.dialog || state?.blocker || obs.cancelled) return { type: "abort", abort: { reason: "input_not_editable" } };
    if (state?.input?.ready && state.input.empty === false) {
      if (state.input.text && draftMatches(flat(state.input.text), expected)) {
        verified = true;
        return { type: "done" };
      }
      return { type: "abort", abort: { reason: "input_not_editable", message: "the terminal returned different text" } };
    }
    if (obs.timed_out) return { type: "abort", abort: { reason: "input_not_editable", message: "the agent has already taken the message" } };
    return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 2000 };
  });
  let previous: string | undefined;
  const clear = strategy((obs) => {
    if (!verified || obs.cancelled || obs.local_active || obs.screen_state?.dialog || obs.screen_state?.blocker) return { type: "abort", abort: { reason: "input_not_editable" } };
    const input = obs.screen_state?.input;
    if (input?.empty === true) return { type: "done" };
    if (previous === input?.text && !obs.timed_out) return { type: "wait", condition: { type: "screenChanged" }, timeout_ms: 2000 };
    if (!input?.text || !(expected.startsWith(flat(input.text)) || draftMatches(flat(input.text), expected)) || previous === input.text)
      return { type: "abort", abort: { reason: "input_not_editable" } };
    previous = input.text;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(options.clear ?? ["ctrl+u"]) }] };
  });
  return sequence(...(options.edit ? [sendKeys([options.edit])] : []), check, options.submit ? sendKeys(["enter"]) : clear);
}
