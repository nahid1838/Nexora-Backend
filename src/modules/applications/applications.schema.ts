import { z } from "zod";
import { ApiError } from "../../shared/errors/ApiError.js";

const applicationSchema = z.strictObject({
  storeName: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(1500),
  contact: z.string().trim().max(254).refine(value => {
    if (z.email().safeParse(value).success) return true;
    const digits = value.replace(/\D/g, "");
    return /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/.test(value) && digits.length >= 7 && digits.length <= 15;
  }),
});

export type ApplicationInput = z.infer<typeof applicationSchema>;

export function parseApplication(body: unknown): ApplicationInput {
  const result = applicationSchema.safeParse(body);
  if (result.success) return result.data;

  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0];
    if (field === "storeName") fields.storeName = "Enter a store name of up to 80 characters.";
    if (field === "description") fields.description = "Describe your store in up to 1,500 characters.";
    if (field === "contact") fields.contact = "Enter a valid email or phone number with 7–15 digits.";
  }
  throw new ApiError(422, "INVALID_INPUT", "Check the application fields.", fields);
}
