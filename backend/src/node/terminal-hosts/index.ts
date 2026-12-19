// The terminal host interface (docs/architecture/terminals.md §2) and the adapters a node may use.

export { type HerdrCoreHostOptions, HerdrCoreTerminalHost } from "./herdr-core/adapter.js";
export { type HerdrCoreEndpointInput, herdrCoreSocketPath } from "./herdr-core/endpoint.js";
export {
  type AttachHandlers,
  type AttachOptions,
  type EndTerminalResult,
  type StartTerminalCommand,
  TERMINAL_HOST_ACCESS_DENIED,
  TERMINAL_HOST_INCOMPATIBLE,
  TERMINAL_HOST_UNAVAILABLE,
  TERMINAL_SESSION_LABEL,
  type TerminalAttachment,
  type TerminalHost,
  type TerminalHostCapabilities,
  TerminalHostError,
  type TerminalHostEvent,
  type TerminalListFilter,
  type TerminalQueryAnswers,
  type TerminalRecord,
} from "./host.js";
