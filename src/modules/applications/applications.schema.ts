import { z } from "zod";
import { ObjectId } from "mongodb";
import { readPagination } from "../../shared/pagination.js";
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

const feedback = z.string().trim().min(1).max(1500);
const reviewSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("Approved"), reason: feedback.optional() }),
  z.strictObject({ status: z.literal("Rejected"), reason: feedback }),
]);

export type ReviewInput = z.infer<typeof reviewSchema>;

export function parseReview(body: unknown): ReviewInput {
  const result = reviewSchema.safeParse(body);
  if (!result.success) {
    throw new ApiError(422, "INVALID_REVIEW", "Choose Approved or Rejected. Rejection requires feedback of up to 1,500 characters.");
  }
  return result.data;
}

export function applicationId(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new ApiError(400, "INVALID_ID", "Invalid application ID.");
  }
  return new ObjectId(value);
}

export function reviewFilters(query: Record<string, unknown>) {
  const status = z.enum(["Pending", "Approved", "Rejected"]).optional().safeParse(query.status);
  if (!status.success) {
    throw new ApiError(400, "INVALID_STATUS", "Unknown application status.");
  }
  return { ...readPagination(query), status: status.data };
}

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
