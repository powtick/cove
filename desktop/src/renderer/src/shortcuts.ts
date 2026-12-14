import { COMMANDS, type Combo, type Command, SHORTCUTS } from "../../shared/shortcuts";
import type { Os, Platform } from "./platform";

export type { Combo, Command } from "../../shared/shortcuts";
export { domainKeyOf, shortcutLabel } from "../../shared/shortcuts";

/**
 * Key handling for the shortcut table (../../shared/shortcuts.ts). Menus write a command's shortcut at
 * the right of its item (states.md §7, `shortcutLabel`); rows and tooltips show none.
 */

export function comboFor(command: Command, platform: Platform): Combo | null {
  return SHORTCUTS[command][platform.host];
}

export function matches(event: KeyboardEvent, combo: Combo, os: Os): boolean {
  const mod = os === "mac" ? event.metaKey : event.ctrlKey;
  const other = os === "mac" ? event.ctrlKey : event.metaKey;
  return event.code === combo.code && mod === !!combo.mod && !other && event.altKey === !!combo.alt && event.shiftKey === !!combo.shift;
}

/** The command a key press triggers on this platform, if any. */
export function commandOf(event: KeyboardEvent, platform: Platform): Command | null {
  for (const command of COMMANDS) {
    const combo = comboFor(command, platform);
    if (combo && matches(event, combo, platform.os)) return command;
    if (combo && command === "zoomIn" && event.key === "+" && matches(event, { ...combo, shift: true }, platform.os)) return "zoomIn";
  }
  return null;
}
