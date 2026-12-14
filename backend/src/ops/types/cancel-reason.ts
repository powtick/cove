import { RESOLUTION_CANCEL_REASONS } from "@agent-bridge/protocol";
import * as z from "zod";

/** Keep the wire field open. Only known values have a specific receipt label. */
export const InteractionCancelReasonSchema = z.enum(RESOLUTION_CANCEL_REASONS).describe("Known reasons for cancelling an interaction. Unknown or missing reasons use the generic cancellation label.");
export type InteractionCancelReason = z.infer<typeof InteractionCancelReasonSchema>;
