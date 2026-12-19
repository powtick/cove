// The receipts a session's settled cards leave (components §6 receipts): what was decided, read off the ABP
// resolution, and where — the route ABP records, and which device or session the hub stamped into the
// answer's `ext._cove.by` (api.md, the gateway's stamps). The device looking at it never fills in for one
// that is not said. Pure: device names come in.

import { type Interaction, interactionOpen } from "@agent-bridge/protocol";
import { type CoveActor, CoveActorSchema, InteractionCancelReasonSchema } from "@cove/backend/ops";
import type { Receipt } from "../conversation";
import { scoped } from "./view";

type Resolution = NonNullable<Interaction["resolution"]>;

interface ReceiptContext {
  readonly hubId: string;
  readonly deviceName: (id: string) => string;
}

const KINDS = new Set(["permission", "question", "plan_approval", "form", "dialog", "auth"]);

/** The stamp the hub put on the answer: who (a device, another session's agent) and through what. */
function stampOf(resolution: Resolution): { actor: CoveActor | undefined; via: unknown } {
  const cove = resolution.ext?._cove;
  const by = typeof cove === "object" && cove !== null && !Array.isArray(cove) ? cove.by : undefined;
  if (typeof by !== "object" || by === null || Array.isArray(by)) return { actor: undefined, via: undefined };
  return { actor: CoveActorSchema.safeParse(by).data, via: by.via };
}

function byOf(resolution: Resolution, ctx: ReceiptContext): Receipt["by"] {
  switch (resolution.by.route) {
    case "client": {
      const { actor, via } = stampOf(resolution);
      if (actor?.kind === "device") return { kind: "device", device: ctx.deviceName(actor.device), notification: via === "notification" };
      if (actor?.kind === "agent") return { kind: "session", session: scoped(ctx.hubId, actor.session) };
      return { kind: "otherDevice" };
    }
    case "terminal":
      return { kind: "terminal" };
    case "agent":
      return { kind: "agent" };
    case "timeout":
      return { kind: "timeout" };
    default:
      return { kind: "unknown" };
  }
}

function permissionWhat(i: Interaction, r: Resolution): Receipt["what"] {
  const option = i.options.find((o) => o.id === r.option);
  if (r.outcome === "denied" || option?.kind === "deny" || option?.kind === "deny_always") return r.reason ? { kind: "denied", note: r.reason } : { kind: "denied" };
  if (option && (option.kind === "allow_session" || option.kind === "allow_always")) return { kind: "allowedScope", scope: option.label };
  return { kind: "allowedOnce" };
}

/** An answered set lists each question with what was answered (labels, then words); a skipped one has no answer. */
function questionWhat(i: Interaction, r: Resolution): Receipt["what"] {
  if (r.outcome === "denied") return { kind: "notAnswered" };
  const rows = (i.questions ?? []).map((q) => {
    const a = r.answers?.find((x) => x.question === q.id);
    const labels = (a?.options ?? []).map((id) => q.options?.find((o) => o.id === id)?.label ?? id);
    const answer = [...labels, ...(a?.text?.trim() ? [a.text.trim()] : [])].join(", ");
    // A secret answer is never written back into the conversation.
    return { id: q.id, question: q.text, ...(answer ? { answer: q.secret ? "••••" : answer } : {}) };
  });
  return rows.some((row) => row.answer !== undefined) ? { kind: "questions", rows } : { kind: "notAnswered" };
}

function planWhat(i: Interaction, r: Resolution): Receipt["what"] {
  const option = i.options.find((o) => o.id === r.option);
  if (r.reason && (option === undefined || option.requires_text || option.kind === "deny")) return { kind: "changesRequested" };
  if (option) return { kind: "answered", choice: option.label };
  return r.outcome === "denied" ? { kind: "denied" } : { kind: "changesRequested" };
}

function whatOf(i: Interaction, r: Resolution): Receipt["what"] {
  if (r.outcome === "cancelled") {
    if (i.kind === "question" && !r.default && r.cancel_reason === undefined) return { kind: "notAnswered" };
    const reason = InteractionCancelReasonSchema.safeParse(r.cancel_reason).data;
    if (reason) return { kind: "cancelled", reason };
    return { kind: "cancelled" };
  }
  switch (i.kind) {
    case "permission":
      return permissionWhat(i, r);
    case "question":
      return questionWhat(i, r);
    case "auth":
    case "dialog": {
      const choice = i.options.find((o) => o.id === r.option);
      if (choice) return { kind: "answered", choice: choice.label };
      if (r.outcome === "denied") return { kind: "denied" };
      return r.outcome === "answered" && r.by.route === "terminal" ? { kind: "answeredInTerminal" } : { kind: "notAnswered" };
    }
    case "plan_approval":
      return planWhat(i, r);
    default:
      return r.outcome === "denied" ? { kind: "denied" } : { kind: "filled", title: i.title };
  }
}

/** The receipt of a card that was settled; none while it waits, or for a kind the session page has no card for. */
export function receiptOf(interaction: Interaction, ctx: ReceiptContext): Receipt | undefined {
  const r = interaction.resolution;
  if (!r || interactionOpen(interaction.state) || !KINDS.has(interaction.kind)) return undefined;
  return { id: interaction.id, what: whatOf(interaction, r), by: byOf(r, ctx), at: r.at };
}
