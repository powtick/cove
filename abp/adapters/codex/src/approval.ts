import { type Dialog, flat, type InputStrategy, type Observation, strategy, toPresses } from "@agent-bridge/adapter";
import { type Interaction, isJsonObject, knownEvent } from "@agent-bridge/protocol";

/** The command in an approval must be the command the client saw, not just a common prefix. */
export function matchesPermission(interaction: Interaction, dialog: Pick<Dialog, "title" | "prompt">): boolean {
  const input = interaction.subject?.input;
  const full = isJsonObject(input) && typeof input.command === "string" ? input.command : undefined;
  const fromTitle = (title: string | undefined) => (title === undefined ? undefined : /^Run (.*)\?$/s.exec(title)?.[1]);
  const expected = full ?? (interaction.subject?.kind === "execute" || fromTitle(interaction.title) !== undefined ? interaction.subject?.summary : undefined) ?? fromTitle(interaction.title);
  if (expected !== undefined) {
    const shown = fromTitle(dialog.title);
    return shown !== undefined && flat(expected) === flat(shown);
  }
  if (interaction.subject?.kind === "edit") return /\b(?:edit|apply|change|write)\b/i.test(dialog.prompt ?? "");
  return !!interaction.prompt && interaction.prompt === dialog.prompt;
}

/** A complete input box or an actual native resolution, not an empty redraw, confirms an answer. */
function permissionSettled(obs: Observation, interaction: Interaction): boolean {
  if (
    obs.events?.some((event) => {
      const known = knownEvent(event);
      return known?.type === "interaction_updated" && known.interaction.id === interaction.id && (known.interaction.state === "resolved" || known.interaction.state === "cancelled");
    })
  ) {
    return true;
  }
  return obs.screen_state?.input?.ready === true && !obs.screen_state?.dialog;
}

/** Sends the chosen key once, and waits for the prompt to have actually left. */
export function answerPermission(interaction: Interaction, optionId: string, allowPersist: boolean): InputStrategy {
  let sent = false;
  let deadline: number | undefined;
  const giveUp = { type: "abort", abort: { reason: "dialog_gone", message: "the expected approval could not be confirmed on the screen" } } as const;
  return strategy((obs) => {
    deadline ??= obs.now_ms + 5000;
    const wait = (): ReturnType<InputStrategy["step"]> =>
      obs.timed_out || obs.now_ms >= deadline! ? giveUp : { type: "wait", condition: { type: "screenChanged" }, timeout_ms: deadline! - obs.now_ms };
    if (sent) return permissionSettled(obs, interaction) ? { type: "done" } : wait();
    const shown = obs.screen_state?.dialog;
    if (shown?.kind !== "permission") {
      return wait();
    }
    if (!matchesPermission(interaction, shown)) return giveUp;
    const requested = interaction.options.find((option) => option.id === optionId);
    const choice = shown.options.find((o) => o.id === optionId) ?? (requested?.kind === "allow_once" || requested?.kind === "deny" ? shown.options.find((o) => o.kind === requested.kind) : undefined);
    if (!choice) return giveUp;
    if (choice.persists && !allowPersist) return { type: "abort", abort: { reason: "persist_not_confirmed" } };
    sent = true;
    deadline = obs.now_ms + 5000;
    return { type: "do", actions: [{ type: "keys", keys: toPresses(choice.keys) }] };
  });
}
