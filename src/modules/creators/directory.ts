import type { Document } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { listingPipeline } from "../products/products.catalog.js";

export function creatorGroups(): Document[] {
  return [
    ...listingPipeline("public", {}),
    { $match: { "seller.store.name": { $type: "string" } } },
    { $group: {
      _id: "$sellerId", productCount: { $sum: 1 }, sales: { $sum: "$totalSales" },
      name: { $first: "$seller.store.name" }, joined: { $first: "$seller.createdAt" },
      image: { $first: { $ifNull: ["$seller.image", null] } },
    } },
  ];
}

export const creatorFields = { $project: {
  _id: 0, id: { $toString: "$_id" }, name: 1, image: 1, productCount: 1,
} };

export function directoryOptions(query: Record<string, unknown>) {
  const { q = "", sort = "popular" } = query;
  if (typeof q !== "string" || q.length > 80 ||
      (sort !== "popular" && sort !== "products" && sort !== "newest")) {
    throw new ApiError(400, "INVALID_QUERY", "Check the creator search and sort options.");
  }
  const field = sort === "popular" ? "sales" : sort === "products" ? "productCount" : "joined";
  return { field, search: q.trim().toLowerCase(), ...readPagination({ page: query.page, pageSize: "20" }) };
}

export async function directory(query: Record<string, unknown>) {
  const { field, search, page, pageSize } = directoryOptions(query);
  const { collections } = await getDatabase();
  const stages = creatorGroups();
  if (search) stages.push({ $match: { $expr: {
    $gte: [{ $indexOfCP: [{ $toLower: "$name" }, { $literal: search }] }, 0],
  } } });
  const result = await collections.products.aggregate([
    ...stages,
    { $facet: {
      rows: [{ $sort: { [field]: -1, _id: -1 } }, { $skip: (page - 1) * pageSize },
        { $limit: pageSize }, creatorFields],
      totals: [{ $count: "count" }],
    } },
  ]).next();
  return paginated(result?.rows ?? [], result?.totals[0]?.count ?? 0, { page, pageSize });
}
