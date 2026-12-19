import type { ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import type { Product } from "../../database/types.js";
import { moneyToNumber } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated } from "../../shared/pagination.js";
import type { productFilters } from "./products.input.js";

// Explicit response fields keep private keys and moderation internals on the server.
export function sellerView(product: Product, category: string | null, detail = false) {
  const summary = {
    id: product._id.toHexString(), name: product.title, thumbnail: product.thumbnail,
    categoryId: product.categoryId.toHexString(), category,
    regular: moneyToNumber(product.regular), effectivePrice: moneyToNumber(product.effectivePrice),
    discountPrice: product.discountPrice ? moneyToNumber(product.discountPrice) : null,
    status: product.status, revision: product.revision, rejectionReason: product.rejectionReason,
    createdAt: product.createdAt, updatedAt: product.updatedAt, archivedAt: product.archivedAt,
    totalSales: product.totalSales, ratingCount: product.ratingCount, averageRating: product.averageRating ?? null,
  };
  if (!detail) return summary;
  const { type, bytes, version } = product.file;
  return {
    ...summary, description: product.description, shortDescription: product.shortDescription,
    previews: product.previews, tags: product.tags, software: product.software ?? [],
    file: { type, bytes, version },
  };
}

export async function listProducts(sellerId: ObjectId, options: ReturnType<typeof productFilters>) {
  const { collections } = await getDatabase();
  const { page, pageSize } = options;
  const filter = { sellerId, deletedAt: { $exists: false }, ...options.filter };
  const [rows, total] = await Promise.all([
    collections.products.find(filter).sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * pageSize).limit(pageSize).toArray(),
    collections.products.countDocuments(filter),
  ]);
  const categories = await collections.categories.find({ _id: { $in: rows.map(row => row.categoryId) } },
    { projection: { name: 1 } }).toArray();
  const names = new Map(categories.map(category => [category._id.toHexString(), category.name]));
  return paginated(rows.map(row => sellerView(row, names.get(row.categoryId.toHexString()) ?? null)), total, options);
}

export async function ownProduct(sellerId: ObjectId, _id: ObjectId) {
  const { collections } = await getDatabase();
  const product = await collections.products.findOne({ _id, sellerId, deletedAt: { $exists: false } });
  if (!product) throw new ApiError(404, "NOT_FOUND", "Product not found.");
  return product;
}

export async function productDetail(sellerId: ObjectId, _id: ObjectId) {
  const product = await ownProduct(sellerId, _id);
  const { collections } = await getDatabase();
  const category = await collections.categories.findOne({ _id: product.categoryId }, { projection: { name: 1 } });
  return sellerView(product, category?.name ?? null, true);
}
