import type { ClientSession, ObjectId } from "mongodb";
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
  await activeCategory(categories, product.categoryId, session);
  return { ...product, file: metadata };
}

export async function activeCategory(categories: Marketplace["categories"], categoryId: ObjectId, session?: ClientSession) {
  const active = await categories.findOne(
    { _id: categoryId, active: true },
    { projection: { name: 1 }, ...(session ? { session } : {}) },
  );
  if (!active) {
    throw new ApiError(422, "INVALID_CATEGORY", "Choose an active category.", {
      categoryId: "This category is no longer available.",
    });
  }
  return active.name;
}
