import { z } from "zod";
import { poisha } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";

// A unique second key keeps equal prices, publication dates and sales in a stable order.
export const catalogSorts = {
  recent: { publishedAt: -1, _id: -1 },
  best: { totalSales: -1, _id: -1 },
  priceAsc: { effectivePrice: 1, _id: 1 },
  priceDesc: { effectivePrice: -1, _id: -1 },
} as const;

export type CatalogSort = keyof typeof catalogSorts;

export function readCatalogSort(value: unknown): CatalogSort {
  if (value === undefined) return "recent";
  if (value === "recent" || value === "best" || value === "priceAsc" || value === "priceDesc") return value;
  throw new ApiError(400, "INVALID_SORT", "Choose a supported product sort order.");
}

// The same tokenizer is used when saving a product and when matching a search.
export function searchWords(value: string) {
  const words = value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(words.map(word => Array.from(word).slice(0, 512).join("")))].slice(0, 2000);
}

const amount = z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.int().nonnegative());
const filters = z.object({
  minPrice: amount.optional(),
  maxPrice: amount.optional(),
  rating: z.string().regex(/^(?:[1-4](?:\.\d{1,2})?|5(?:\.0{1,2})?)$/).transform(Number).optional(),
  fileType: z.literal("zip").optional(),
});

export function catalogFilters(query: Record<string, unknown>) {
  const result = filters.safeParse(query);
  if (!result.success) {
    throw new ApiError(400, "INVALID_FILTER", "Check the prices, minimum rating and file type.");
  }
  const { minPrice, maxPrice, rating, fileType } = result.data;
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) {
    throw new ApiError(400, "INVALID_FILTER", "Minimum price cannot exceed maximum price.");
  }

  const match: Record<string, unknown> = {};
  if (minPrice !== undefined || maxPrice !== undefined) {
    match.effectivePrice = {
      ...(minPrice !== undefined && { $gte: poisha(minPrice) }),
      ...(maxPrice !== undefined && { $lte: poisha(maxPrice) }),
    };
  }
  if (rating !== undefined) match.averageRating = { $gte: rating };
  if (fileType) match["file.type"] = fileType;
  return match;
}
