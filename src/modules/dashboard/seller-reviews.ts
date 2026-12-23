import type { Document, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";

type Options = ReturnType<typeof readPagination>;
export type ReviewFilters = { productId?: ObjectId; rating?: number };

export type ReviewCard = {
  id: string;
  productId: string;
  product: string;
  reviewer: string;
  rating: number;
  comment: string;
  createdAt: string;
};

export type ProductOption = { id: string; title: string };

type Stored = {
  id: string;
  productId: string;
  product: string;
  reviewer: string;
  rating: number;
  comment: string;
  createdAt: Date;
};

type Facet = { rows: Stored[]; count: { total: number }[] };

const hex = /^[a-f0-9]{24}$/;

export function reviewQuery(query: Record<string, unknown>): ReviewFilters {
  const supported = ["productId", "rating", "page", "pageSize"];
  if (Object.keys(query).some(key => !supported.includes(key))) {
    throw new ApiError(400, "INVALID_QUERY", "Only productId, rating, page and pageSize are supported.");
  }
  const filters: ReviewFilters = {};
  const product = query.productId;
  if (product !== undefined) {
    if (typeof product !== "string" || !hex.test(product)) {
      throw new ApiError(400, "INVALID_ID", "Invalid product or review ID.");
    }
    filters.productId = objectId(product);
  }
  const rating = query.rating;
  if (rating !== undefined) {
    if (typeof rating !== "string" || !/^[1-5]$/.test(rating)) {
      throw new ApiError(400, "INVALID_RATING", "Rating must be a whole number from 1 to 5.");
    }
    filters.rating = Number(rating);
  }
  return filters;
}

// A filter for another Seller's listing simply has no bounds, so isolation needs no extra stage.
export function reviewBounds(owned: ObjectId[], productId?: ObjectId) {
  if (!productId) return owned;
  return owned.filter(id => id.equals(productId));
}

// The index bounds carry ownership, so a foreign review can never match.
export function reviewPipeline(products: ObjectId[], filters: ReviewFilters, options: Options): Document[] {
  const { page, pageSize } = options;
  return [
    { $match: { status: "Visible", deletedAt: { $exists: false }, productId: { $in: products }, ...(filters.rating && { rating: filters.rating }) } },
    // Newest first with a stable tie break, taken from the index order.
    { $sort: { createdAt: -1, _id: -1 } },
    { $lookup: {
      from: "products", localField: "productId", foreignField: "_id",
      pipeline: [{ $project: { title: 1 } }], as: "listing",
    } },
    { $unwind: "$listing" },
    // Only an active author keeps a visible identity.
    { $lookup: {
      from: "users", localField: "buyerId", foreignField: "_id",
      pipeline: [{ $match: { status: "Active" } }, { $project: { name: 1 } }], as: "author",
    } },
    { $unwind: "$author" },
    // Rows and total read the same filtered stream, so the count can never overshoot.
    { $facet: {
      rows: [
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize },
        { $project: {
          _id: 0, id: { $toString: "$_id" }, productId: { $toString: "$productId" },
          product: "$listing.title", reviewer: "$author.name",
          rating: 1, comment: 1, createdAt: 1,
        } },
      ],
      count: [{ $count: "total" }],
    } },
  ];
}

// Only public profile fields leave the database: never the buyer, order or email.
export function reviewLine(row: Stored): ReviewCard {
  return {
    id: row.id,
    productId: row.productId,
    product: row.product,
    reviewer: row.reviewer,
    rating: row.rating,
    comment: row.comment,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function sellerReviews(sellerId: ObjectId, filters: ReviewFilters, options: Options) {
  const { collections } = await getDatabase();
  const owned = await collections.products
    .find({ sellerId }, { projection: { _id: 1 } })
    .map(document => document._id)
    .toArray();
  const bounds = reviewBounds(owned, filters.productId);
  if (!bounds.length) return paginated<ReviewCard>([], 0, options);
  const result = await collections.reviews
    .aggregate<Facet>(reviewPipeline(bounds, filters, options))
    .next();
  return paginated((result?.rows ?? []).map(reviewLine), result?.count[0]?.total ?? 0, options);
}

// The product filter lists this Seller's own catalogue, including listings that no longer sell.
export async function sellerReviewProducts(sellerId: ObjectId): Promise<ProductOption[]> {
  const { collections } = await getDatabase();
  const products = await collections.products
    .find({ sellerId }, { projection: { title: 1 } })
    .sort({ title: 1, _id: 1 })
    .toArray();
  return products.map(product => ({ id: product._id.toHexString(), title: product.title }));
}
