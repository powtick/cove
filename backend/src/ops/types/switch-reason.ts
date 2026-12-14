import * as z from "zod";

/** Failure of a pending service switch, shared by the prompt error and its historical receipt. */
export const ServiceSwitchReasonSchema = z
  .enum([
    "service_removed",
    "not_found",
    "host_unreachable",
    "agent_unavailable",
    "exit_unconfirmed",
    "launch_failed",
    "not_resumable",
    "already_live",
    "service_not_for_agent",
    "invalid_params",
    "internal",
  ])
  .describe("Stable reason for service_switch_failed, without node or agent output.");
export type ServiceSwitchReason = z.infer<typeof ServiceSwitchReasonSchema>;

/** Only publish known codes when reading node failures or stored results. */
export const ReportedSwitchReason = ServiceSwitchReasonSchema.catch("internal");
