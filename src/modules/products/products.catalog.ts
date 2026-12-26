import type { Document, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { productFilters, productId } from "./products.input.js";
import { catalogFilters, catalogSorts, readCatalogSort, searchWords, type CatalogSort } from "./catalog-filters.js";

type Audience = "admin" | "public";

// Join only the seller and category fields needed for a listing.
export function listingPipeline(audience: Audience, match: Document, sort: CatalogSort = "recent"): Document[] {
  const isPublic = audience === "public";
  const stages: Document[] = [
    { $match: { ...match, deletedAt: { $exists: false }, ...(isPublic ? { status: "Approved" } : {}) } },
    { $sort: isPublic ? catalogSorts[sort] : { createdAt: -1, _id: -1 } },
    { $lookup: {
      from: "users", localField: "sellerId", foreignField: "_id", as: "seller",
      pipeline: [{ $project: { name: 1, "store.name": 1, image: 1, status: 1, role: 1, createdAt: 1 } }],
    } },
    { $unwind: { path: "$seller", preserveNullAndEmptyArrays: !isPublic } },
    { $lookup: {
      from: "categories", localField: "categoryId", foreignField: "_id", as: "category",
      pipeline: [{ $project: { name: 1, slug: 1, active: 1 } }],
    } },
    { $unwind: { path: "$category", preserveNullAndEmptyArrays: !isPublic } },
  ];
  if (isPublic) {
    stages.push({ $match: { "seller.role": "Seller", "seller.status": "Active", "category.active": true } });
  }
  return stages;
}

// Allowlist all output fields. Never include the storage key or the joined account.
export function projection(audience: Audience, detail: boolean) {
  const fields: Document = {
    _id: 0, id: { $toString: "$_id" }, name: "$title", thumbnail: 1,
    sellerId: { $toString: "$sellerId" }, seller: { $ifNull: ["$seller.store.name", "$seller.name"] },
    categoryId: { $toString: "$categoryId" }, category: "$category.name", categorySlug: "$category.slug",
    regular: { $toDouble: "$regular" }, discountPrice: { $toDouble: "$discountPrice" },
    effectivePrice: { $toDouble: "$effectivePrice" }, totalSales: 1,
    ratingCount: 1, averageRating: { $ifNull: ["$averageRating", null] },
    createdAt: 1, updatedAt: 1, publishedAt: 1,
  };
  if (detail) {
    Object.assign(fields, {
      shortDescription: 1, description: 1, tags: 1, software: 1, previews: 1,
      "file.bytes": 1, "file.type": 1,
    });
  }
  if (audience === "admin") {
    Object.assign(fields, { status: 1, revision: 1, rejectionReason: 1, archivedAt: 1 });
    if (detail) Object.assign(fields, { reviewedAt: 1, reviewedBy: 1, "file.version": 1 });
  }
  return { $project: fields };
}

export function catalogPipeline(audience: Audience, match: Document, sort: CatalogSort, page: number, pageSize: number) {
  // Count and page the same visible listings after checking seller and category access.
  return [
    ...listingPipeline(audience, match, sort),
    { $facet: {
      rows: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }, projection(audience, false)],
      count: [{ $count: "total" }],
    } },
  ];
}

export async function catalog(audience: Audience, query: Record<string, unknown>) {
  const { page, pageSize } = readPagination(query);
  const match: Document = audience === "admin" ? productFilters(query).filter : catalogFilters(query);
  if (query.sellerId !== undefined) match.sellerId = productId(query.sellerId);
  if (audience === "public" && query.onSale !== undefined) {
    if (query.onSale !== "true" && query.onSale !== "false") {
      throw new ApiError(400, "INVALID_FILTER", "Use true or false for onSale.");
    }
    match.discountPrice = { $exists: query.onSale === "true" };
  }

  const sort = audience === "public" ? readCatalogSort(query.sort) : "recent";
  if (sort === "best") match.totalSales = { $gt: 0 };
  const { collections } = await getDatabase();
  if (audience === "public" && query.category !== undefined) {
    if (typeof query.category !== "string" || !/^[a-z0-9-]{1,512}$/.test(query.category)) {
      throw new ApiError(400, "INVALID_CATEGORY", "Choose a valid category.");
    }
    const category = await collections.categories.findOne({ slug: query.category, active: true });
    if (!category) return paginated([], 0, { page, pageSize });
    match.categoryId = category._id;
  }
  if (audience === "public" && query.q !== undefined) {
    if (typeof query.q !== "string" || query.q.length > 120) {
      throw new ApiError(400, "INVALID_QUERY", "Use up to 120 characters.");
    }
    const words = searchWords(query.q);
    if (!words.length && query.q.trim()) return paginated([], 0, { page, pageSize });
    if (words.length) match.searchTerms = { $all: words };
  }
  const pipeline = catalogPipeline(audience, match, sort, page, pageSize);
  const result = await collections.products.aggregate(pipeline).next();
  return paginated(result?.rows ?? [], result?.count[0]?.total ?? 0, { page, pageSize });
}

export async function catalogDetail(audience: Audience, _id: ObjectId) {
  const { collections } = await getDatabase();
  const product = await collections.products.aggregate([
    ...listingPipeline(audience, { _id }), projection(audience, true),
  ]).next();
  if (!product) throw new ApiError(404, "NOT_FOUND", "Product not found.");
  return product;
}
