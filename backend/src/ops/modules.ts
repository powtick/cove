import { openEnum } from "@agent-bridge/protocol";
import * as z from "zod";

export const HubModuleValues = z.enum(["push", "automations", "plugins", "topics", "inbox", "im", "backup"]);
export type HubModule = z.infer<typeof HubModuleValues>;
export const HubModuleSchema = openEnum(HubModuleValues.options, "Modules enabled on this hub.");
export const DEFAULT_MODULES: readonly HubModule[] = ["push", "automations", "plugins", "topics", "inbox", "backup"];
