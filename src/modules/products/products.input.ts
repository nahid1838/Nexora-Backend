import { ObjectId } from "mongodb";
import type { Product } from "../../database/types.js";
import { moneyToNumber } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { readPagination } from "../../shared/pagination.js";
import { parseProductFields } from "./products.schema.js";

export function productId(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new ApiError(400, "INVALID_ID", "Invalid product ID.");
  }
  return new ObjectId(value);
}

export function productFilters(query: Record<string, unknown>) {
  const { status } = query;
  if (status !== undefined && status !== "Pending" && status !== "Approved"
    && status !== "Rejected" && status !== "Archived") {
    throw new ApiError(400, "INVALID_STATUS", "Unknown product status.");
  }
  const filter: { status?: Product["status"] } = {};
  if (status) filter.status = status;
  return { ...readPagination(query), filter };
}

export function expectedRevision(value: unknown) {
  const revision = typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new ApiError(422, "INVALID_REVISION", "Provide the current product revision.");
  }
  return revision;
}

// Multer returns a string for one value and an array for repeated multipart fields.
export function productInput(input: Record<string, unknown>, current?: Product) {
  const fields = { ...input };
  for (const key of ["previews", "tags", "software"]) {
    if (typeof fields[key] === "string") fields[key] = [fields[key]];
  }
  if (!current) return parseProductFields(fields);

  // Validate partial edits against the complete listing, including the existing price.
  const merged = {
    name: current.title, categoryId: current.categoryId.toHexString(),
    shortDescription: current.shortDescription, description: current.description,
    thumbnail: current.thumbnail, previews: current.previews, tags: current.tags,
    regular: moneyToNumber(current.regular),
    ...(current.software ? { software: current.software } : {}),
    ...(current.discountPrice ? { discountPrice: moneyToNumber(current.discountPrice) } : {}),
    ...fields,
  };
  if (fields.discountPrice === "") delete merged.discountPrice;
  if (input.software === "") delete merged.software;
  return parseProductFields(merged);
}

export type ProductContent = ReturnType<typeof productInput>;

export function searchTerms(content: ProductContent, creator: string, category: string, type: string) {
  const words = [content.title, creator, category, type, ...content.tags, ...(content.software ?? []),
    content.shortDescription, content.description].join(" ").normalize("NFKC").toLowerCase();
  const tokens = words.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return [...new Set(tokens.map(token => Array.from(token).slice(0, 512).join("")))].slice(0, 2000);
}
