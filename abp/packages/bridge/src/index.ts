/**
 * The bridge side of the Agent Bridge Protocol.
 *
 * {@link BridgeEngine} is a pure state machine holding all bridge logic:
 * every method takes an input (terminal bytes, a hook request, a file read,
 * client bytes, the time…) and returns the outputs the product must carry
 * out. {@link Bridge} connects it to interfaces the product implements
 * (`Store`, `AgentFs`, `Terminals`, `Clients`, `Launcher`, `Clock`, …) and
 * carries the outputs out in lanes; it does no I/O of its own either.
 *
 * ABP does the logic; the product only does I/O.
 */

export * from "./catchup.js";
export * from "./content.js";
export * from "./driver.js";
export * from "./engine.js";
export * from "./front.js";
export * from "./pages.js";
export { previewTargetKey } from "./preview.js";
export * from "./pump.js";
export * from "./shipped.js";
export * from "./store-link.js";
export { automaticTitle, boundText, itemMeta, Timeline } from "./timeline.js";
export * from "./types.js";

import { STORE_LINK_SCHEMAS } from "./store-link.js";
import {
  BridgeConfigSchema,
  BridgeInputSchema,
  BridgeNoticeSchema,
  BridgeOutputSchema,
  FileCursorSchema,
  HookRequestSchema,
  SessionHeadSchema,
  SessionSpecSchema,
  SummaryPageSchema,
  SummaryQuerySchema,
  TerminalSpecSchema,
  TurnPageSchema,
} from "./types.js";

// Refer to the named schemas so declaration emit never has to inline the entire event and session graphs.
type BridgeSchemas = typeof STORE_LINK_SCHEMAS & {
  readonly BridgeConfig: typeof BridgeConfigSchema;
  readonly BridgeInput: typeof BridgeInputSchema;
  readonly BridgeNotice: typeof BridgeNoticeSchema;
  readonly BridgeOutput: typeof BridgeOutputSchema;
  readonly FileCursor: typeof FileCursorSchema;
  readonly HookRequest: typeof HookRequestSchema;
  readonly SessionHead: typeof SessionHeadSchema;
  readonly SessionSpec: typeof SessionSpecSchema;
  readonly SummaryPage: typeof SummaryPageSchema;
  readonly SummaryQuery: typeof SummaryQuerySchema;
  readonly TerminalSpec: typeof TerminalSpecSchema;
  readonly TurnPage: typeof TurnPageSchema;
};

/** Bridge-side data shared across languages, by name. */
export const BRIDGE_SCHEMAS: BridgeSchemas = {
  BridgeConfig: BridgeConfigSchema,
  BridgeInput: BridgeInputSchema,
  BridgeNotice: BridgeNoticeSchema,
  BridgeOutput: BridgeOutputSchema,
  FileCursor: FileCursorSchema,
  HookRequest: HookRequestSchema,
  SessionHead: SessionHeadSchema,
  SessionSpec: SessionSpecSchema,
  SummaryPage: SummaryPageSchema,
  SummaryQuery: SummaryQuerySchema,
  TerminalSpec: TerminalSpecSchema,
  TurnPage: TurnPageSchema,
  ...STORE_LINK_SCHEMAS,
};
