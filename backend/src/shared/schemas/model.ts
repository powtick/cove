import * as z from "zod";

export const MenuModelSchema = z.object({ name: z.string(), efforts: z.array(z.string()), default_effort: z.string().nullable(), image_input: z.boolean() });
export type MenuModel = z.infer<typeof MenuModelSchema>;
