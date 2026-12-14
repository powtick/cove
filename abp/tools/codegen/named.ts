/**
 * Every cross-language type by name: the source of `schema/` and of the
 * generated Swift types.
 */
import { ADAPTER_SCHEMAS } from "@agent-bridge/adapter";
import { BRIDGE_SCHEMAS } from "@agent-bridge/bridge";
import { PROTOCOL_SCHEMAS } from "@agent-bridge/protocol";
import { RAW_SCHEMAS } from "@agent-bridge/raw";
import { TERM_SCHEMAS } from "@agent-bridge/term";

export const NAMED_SCHEMAS = { ...PROTOCOL_SCHEMAS, ...TERM_SCHEMAS, ...RAW_SCHEMAS, ...ADAPTER_SCHEMAS, ...BRIDGE_SCHEMAS };
