import { z } from "zod";
import { ApiError } from "../../shared/errors/ApiError.js";

const image = z.string().trim().max(2048).regex(/^https:\/\/\S+$/).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
});

export const profileSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  image: image.optional(),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{5,18}[0-9]$/).nullable().optional(),
  bio: z.string().trim().min(1).max(500).nullable().optional(),
}).refine(data => Object.keys(data).length > 0);

export const roleSchema = z.strictObject({ role: z.enum(["Buyer", "Seller", "Admin"]) });
export const statusSchema = z.strictObject({ status: z.enum(["Active", "Blocked"]) });
export type ProfileEdit = z.infer<typeof profileSchema>;
export type AccessEdit = z.infer<typeof roleSchema> | z.infer<typeof statusSchema>;

export function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(422, "INVALID_INPUT", "Check the submitted fields.");
  return result.data;
}
