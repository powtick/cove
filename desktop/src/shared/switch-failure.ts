import { ServiceSwitchReasonSchema } from "@cove/backend/ops";
import type { Translate } from "@design/strings/format.js";

const codes = ServiceSwitchReasonSchema.enum;
const causes = new Map<string, string>([
  [codes.service_removed, "removed"],
  [codes.not_found, "removed"],
  [codes.host_unreachable, "offline"],
  [codes.agent_unavailable, "unavailable"],
  [codes.exit_unconfirmed, "unconfirmed"],
  [codes.launch_failed, "launch"],
]);

/** The refusal is the same on either client. Only a confirmed restoration names the previous model. */
export function switchFailureText(t: Translate, model: string, code: string | undefined, previous?: string): string {
  const reason = t(`detail.models.reasons.${causes.get(code ?? "") ?? "resume"}`);
  return previous === undefined ? t("detail.models.refused", { model, reason }) : t("detail.models.failed", { model, reason, previous });
}
