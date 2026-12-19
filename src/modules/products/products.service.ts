import type { ClientSession } from "mongodb";
import type { Marketplace } from "../../database/collections.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { parseProductFile, type FilePolicy } from "./product-file.js";
import { parseProductFields } from "./products.schema.js";

// Run again in the submission transaction so an old dropdown selection cannot
// bypass the active-category check. Only validated fields leave this function.
export async function validateProduct(
  categories: Marketplace["categories"],
  fields: unknown,
  file: unknown,
  policy: FilePolicy,
  session?: ClientSession,
) {
  const product = parseProductFields(fields);
  const metadata = parseProductFile(file, policy);
  const active = await categories.findOne(
    { _id: product.categoryId, active: true },
    { projection: { _id: 1 }, ...(session ? { session } : {}) },
  );
  if (!active) {
    throw new ApiError(422, "INVALID_CATEGORY", "Choose an active category.", {
      categoryId: "This category is no longer available.",
    });
  }
  return { ...product, file: metadata };
}
