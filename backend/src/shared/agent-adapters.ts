import type { AgentDefinition } from "@agent-bridge/adapter";
import agy from "@agent-bridge/adapter-agy";
import claudeCode from "@agent-bridge/adapter-claude-code";
import codex from "@agent-bridge/adapter-codex";
import shell from "@agent-bridge/adapter-shell";

/** The node decodes live records and the hub decodes the same records from its hosted store. */
export const DEFAULT_AGENT_ADAPTERS: readonly AgentDefinition[] = [claudeCode, codex, agy, shell];
