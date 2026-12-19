import { z } from "zod";
import { objectId, poisha } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";

const text = z.string().trim().min(1).max(512);
const description = z.string().trim().min(1).max(20_000);
const labels = z.array(text).max(50);

// Validate direct public image links. The upload service must check the image bytes too.
export const publicImageUrl = z.string().trim().max(2048).regex(
  /^https:\/\/i\.ibb\.co\/(?:[a-zA-Z0-9_-]+\/)+[a-zA-Z0-9_.-]+\.(?:jpg|jpeg|png|webp)$/i,
  "Use a direct HTTPS ImgBB link to a JPEG, PNG or WebP image.",
).refine(value => value.startsWith("https://"));

// Multipart fields arrive as strings. Never round decimals or coerce booleans to prices.
const price = z.union([z.number(), z.string().regex(/^[1-9]\d*$/).transform(Number)])
  .pipe(z.int().positive());

const productFields = z.strictObject({
  name: text,
  categoryId: z.string().regex(/^[a-f0-9]{24}$/i, "Select a valid category."),
  shortDescription: description,
  description,
  thumbnail: publicImageUrl,
  previews: z.array(publicImageUrl).min(1).max(20),
  tags: labels.min(1),
  software: labels.optional(),
  regular: price,
  discountPrice: price.optional(),
}).refine(fields => fields.discountPrice === undefined || fields.discountPrice < fields.regular, {
  path: ["discountPrice"],
  message: "Discount price must be lower than the regular price.",
});

export function parseProductFields(input: unknown) {
  const result = productFields.safeParse(input);
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const field = issue.path[0];
      if (typeof field === "string") fields[field] = issue.message;
    }
    throw new ApiError(422, "INVALID_PRODUCT", "Check the product fields.", fields);
  }

  const { name, categoryId, regular, discountPrice, software, ...content } = result.data;
  return {
    ...content,
    title: name,
    categoryId: objectId(categoryId),
    regular: poisha(regular),
    effectivePrice: poisha(discountPrice ?? regular),
    ...(discountPrice !== undefined ? { discountPrice: poisha(discountPrice) } : {}),
    ...(software !== undefined ? { software } : {}),
  };
}
