import * as z from "zod";
import { CARD } from "../../shared/constants.js";

const label = z.string().max(CARD.label).regex(/\S/);
const id = z
  .string()
  .min(1)
  .max(CARD.id)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
const value = z.string().max(CARD.value);
const text = z.string().max(CARD.text).regex(/\S/);
const at = z.iso.datetime({ offset: true });
const items = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(CARD.items);

export const CardFieldSchema = z.strictObject({ label, value, before: value.optional(), format: z.enum(["text", "code", "time"]).optional() });
export const CardItemSchema = z.strictObject({
  file: id.optional(),
  size: z.int().nonnegative().optional(),
  type: label.optional(),
  text: value,
  note: value.optional(),
  format: z.enum(["text", "code"]).optional(),
});
export const PluginCardOptionSchema = z.strictObject({ id, label, detail: value.optional(), recommended: z.boolean().optional() });
const fields = z.strictObject({ kind: z.literal("fields"), items: items(CardFieldSchema) });
const source = z.strictObject({ kind: z.literal("source"), label, text, from: value.optional(), at: at.optional() });
const message = z.strictObject({ kind: z.literal("text"), label: label.optional(), text });
const list = z.strictObject({ kind: z.literal("list"), label: label.optional(), items: items(CardItemSchema) });
const previewList = list.extend({ items: items(CardItemSchema.omit({ size: true, type: true }).extend({ file: value.optional() })) });
const choice = z.strictObject({ kind: z.literal("choice"), id, label, multi: z.boolean().optional(), options: items(PluginCardOptionSchema) });
const heading = { title: z.string().max(CARD.title).regex(/\S/), verb: z.string().max(CARD.verb).regex(/\S/), danger: z.boolean().optional() };
export const previewInput = z.strictObject({
  ...heading,
  blocks: z
    .array(z.discriminatedUnion("kind", [fields, source, message, previewList, choice]))
    .min(1)
    .max(CARD.blocks),
});
export const CardBlockSchema = z.discriminatedUnion("kind", [fields, source, message, list, choice.extend({ selected: z.array(id), minimum: z.int().optional() })]);
export type CardBlock = z.infer<typeof CardBlockSchema>;
export const PluginApprovalResultSchema = z.object({
  plugin: z.string(),
  account: z.string().optional(),
  device: z.string().optional(),
  ...heading,
  verb: heading.verb.optional(),
  blocks: z.array(CardBlockSchema).max(CARD.blocks).min(1),
});
export const cardSelections = z.record(id, z.union([id, z.array(id).max(CARD.items)]));
