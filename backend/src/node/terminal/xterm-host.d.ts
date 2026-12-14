// The xterm.js addons' typings import their host from `@xterm/xterm`, whose typings pull in the DOM
// library. The backend runs them on `@xterm/headless`; backend/tsconfig.json points `@xterm/xterm` here so
// the DOM types stay out of the backend. Only what the addons' typings name is declared.
import type { IBufferRange, IMarker, ITerminalAddon, Terminal } from "@xterm/headless";

export type { IBufferRange, IMarker, ITerminalAddon, Terminal };
