import { type FormField as AbpFormField, capabilityParams, type Interaction, knownItemBody, type SessionSnapshot } from "@agent-bridge/protocol";
import type { FormField } from "@design/fixtures/form.js";
import type { Card } from "../conversation";
import { contentOf, field } from "./steps";

/** The open interaction, including screens that can only be answered from the terminal. */
export function cardOf(
  interaction: Interaction,
  snapshot: { items: SessionSnapshot["items"]; session?: Pick<SessionSnapshot["session"], "workspace" | "capabilities"> },
  place = "",
): Card | undefined {
  if (!interaction.answerable.includes("client")) return terminalCard(interaction);
  switch (interaction.kind) {
    case "dialog":
      return dialogOf(interaction);
    case "permission": {
      const call = snapshot.items.find((i) => i.id === interaction.tool_call || (i.body.type === "tool_call" && "call_id" in i.body && i.body.call_id === interaction.tool_call));
      const body = call ? knownItemBody(call.body) : undefined;
      const tool = body?.type === "tool_call" ? body : undefined;
      const command = field(interaction.subject?.input, "command") ?? (tool ? field(tool.input, "command") : undefined) ?? interaction.subject?.summary ?? interaction.title;
      const worktree = snapshot.session?.workspace?.worktree;
      const cwd = contentOf(tool?.content, "command")?.cwd?.path ?? (typeof worktree === "string" ? worktree : place);
      const scopes = interaction.options.filter((o) => o.kind === "allow_session" || o.kind === "allow_always").map((o) => ({ id: o.id, label: o.label, persists: o.persists === true }));
      return { kind: "permission", command, cwd, reason: interaction.subject?.reason ?? interaction.prompt, ...(scopes.length > 0 ? { scopes } : {}) };
    }
    case "question":
      return {
        kind: "question",
        questions: (interaction.questions ?? []).map((q) => ({
          id: q.id,
          header: q.header ?? "",
          question: q.text,
          options: (q.options ?? []).map((o) => ({ id: o.id, label: o.label, ...(o.description ? { desc: o.description } : {}), ...(o.recommended ? { recommended: true } : {}) })),
          ...(q.mode === "multi" ? { multi: true } : {}),
          ...(q.allow_other || q.mode === "text" ? { free: true } : {}),
          ...(q.secret ? { secret: true } : {}),
        })),
        // The agent takes a set with some questions skipped, as its terminal does (`skip_questions`).
        ...(capabilityParams(snapshot.session?.capabilities ?? {}, "interaction.question", 1)?.skip_questions === true ? { skip: true } : {}),
      };
    case "plan_approval":
      return { kind: "plan", title: interaction.title, options: interaction.options.map((o) => ({ id: o.id, label: o.label })) };
    case "form":
      return { kind: "form", title: interaction.title, prompt: interaction.prompt, fields: (interaction.fields ?? []).map(fieldOf) };
    default:
      return undefined;
  }
}

/** A form field as the form card reads it (design/fixtures/form.js): the same fields, choices by their value. */
function fieldOf(f: AbpFormField): FormField {
  return {
    id: f.id,
    label: f.label,
    type: f.type,
    ...(f.description ? { description: f.description } : {}),
    ...(f.required === undefined ? {} : { required: f.required }),
    ...(f.choices ? { choices: f.choices.map((c) => ({ value: String(c.value), ...(c.label ? { label: c.label } : {}) })) } : {}),
    ...(f.default === undefined ? {} : { default: f.default }),
    ...(f.min === undefined ? {} : { min: f.min }),
    ...(f.max === undefined ? {} : { max: f.max }),
    ...(f.secret ? { secret: true } : {}),
  };
}

const terminalSubjects: Readonly<Record<string, Extract<Card, { kind: "terminal" }>["subject"]>> = {
  plan_approval: "plan",
  permission: "permission",
  form: "form",
  question: "question",
};

function terminalCard(interaction: Interaction): Card {
  return { kind: "terminal", subject: terminalSubjects[interaction.kind] ?? "dialog", ...dialogText(interaction) };
}

function dialogText(interaction: Interaction) {
  const [first = "", ...lines] = interaction.prompt.split("\n");
  const title = interaction.title.trim() || first;
  const prompt = title === first ? lines.join("\n") : interaction.prompt;
  return { title, prompt };
}

function dialogOf(interaction: Interaction): Card {
  const selected = "selected" in interaction ? interaction.selected : undefined;
  const options = interaction.options.map((o) => ({ id: o.id, label: o.label, persists: o.persists === true }));
  return { kind: "dialog", ...dialogText(interaction), options, ...(typeof selected === "string" ? { selected } : {}) };
}
