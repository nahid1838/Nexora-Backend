import type { Document, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { poisha } from "../../database/values.js";
import { listingPipeline, projection } from "../products/products.catalog.js";

export const CANDIDATE_LIMIT = 20;

export type CategoryOption = { id: ObjectId; name: string; slug: string };

// Card-level public catalog fields: what every product card returns.
export type Card = {
  id: string;
  name: string;
  thumbnail: string;
  sellerId: string;
  seller: string;
  categoryId: string;
  category: string;
  categorySlug: string;
  regular: number;
  discountPrice: number | null;
  effectivePrice: number;
  totalSales: number;
  ratingCount: number;
  averageRating: number | null;
  createdAt: Date;
  updatedAt?: Date;
  publishedAt?: Date;
};

// Candidate rows come from projection("public", true): card fields plus public detail fields
// used only for ranking. Never a storage key or account record.
export type Candidate = Card & {
  shortDescription?: string;
  description?: string;
  tags?: string[];
  software?: string[];
  previews?: string[];
  file?: { bytes?: number; type?: string };
};

// Card-shaped output only; detail fields on a row never reach the response.
export function toCard<Reason extends string | null>(row: Card, reason: Reason) {
  return {
    id: row.id, name: row.name, thumbnail: row.thumbnail,
    sellerId: row.sellerId, seller: row.seller,
    categoryId: row.categoryId, category: row.category, categorySlug: row.categorySlug,
    regular: row.regular, discountPrice: row.discountPrice ?? null,
    effectivePrice: row.effectivePrice, totalSales: row.totalSales,
    ratingCount: row.ratingCount, averageRating: row.averageRating ?? null,
    createdAt: row.createdAt, updatedAt: row.updatedAt ?? null,
    publishedAt: row.publishedAt ?? null, reason,
  };
}

// Integer-poisha price bounds shared by candidate retrieval and the fresh availability check.
export function priceLimit(minPrice?: number, maxPrice?: number): Document {
  if (minPrice === undefined && maxPrice === undefined) return {};
  return {
    effectivePrice: {
      ...(minPrice !== undefined && { $gte: poisha(minPrice) }),
      ...(maxPrice !== undefined && { $lte: poisha(maxPrice) }),
    },
  };
}

export type CandidateInput = {
  keywords: string[];
  minPrice?: number;
  maxPrice?: number;
  categoryId?: ObjectId;
};

export async function activeCategories(): Promise<CategoryOption[]> {
  const { collections } = await getDatabase();
  const categories = await collections.categories
    .find({ active: true }, { projection: { name: 1, slug: 1 } })
    .sort({ displayOrder: 1, _id: 1 })
    .toArray();
  return categories.map(category => ({ id: category._id, name: category.name, slug: category.slug }));
}

// Explicit limits are part of every match: no relaxation may widen price or category.
function explicitLimits(input: CandidateInput): Document {
  return {
    ...(input.categoryId && { categoryId: input.categoryId }),
    ...priceLimit(input.minPrice, input.maxPrice),
  };
}

// listingPipeline applies the public catalog rules (Approved, not deleted, active Seller
// and active category); the projection never includes a storage key or joined account.
async function candidates(match: Document, keywords?: string[]) {
  const { collections } = await getDatabase();
  const stages: Document[] = [...listingPipeline("public", match, keywords ? "recent" : "best")];
  if (keywords?.length) {
    stages.push(
      { $addFields: { matchScore: { $size: { $setIntersection: ["$searchTerms", keywords] } } } },
      { $sort: { matchScore: -1, totalSales: -1, publishedAt: -1, _id: -1 } },
    );
  }
  stages.push({ $limit: CANDIDATE_LIMIT }, projection("public", true));
  return collections.products.aggregate<Candidate>(stages).toArray();
}

// Up to 20 approved candidates: all query words first, then any word by match score, then
// the best-selling listings within the explicit limits so the model always has a bounded
// public candidate set to rank.
export async function findCandidates(input: CandidateInput) {
  const limits = explicitLimits(input);
  const { keywords } = input;
  if (keywords.length) {
    const all = await candidates({ ...limits, searchTerms: { $all: keywords } }, keywords);
    if (all.length) return all;
    if (keywords.length > 1) {
      const any = await candidates({ ...limits, searchTerms: { $in: keywords } }, keywords);
      if (any.length) return any;
    }
  }
  return candidates(limits);
}
