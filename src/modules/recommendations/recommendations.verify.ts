import type { Document, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { objectId } from "../../database/values.js";
import type { RankPick } from "../../integrations/gemini/rank.js";
import { listingPipeline, projection } from "../products/products.catalog.js";
import { priceLimit, toCard, type Candidate, type Card } from "./recommendations.catalog.js";

export const RESULT_LIMIT = 5;

// Only IDs that were actually supplied as candidates survive, once each, in ranked order:
// anything the model invented or repeated is dropped before it can become a card.
export function choosePicks(picks: RankPick[], candidates: Candidate[]) {
  const allowed = new Set(candidates.map(candidate => candidate.id));
  const seen = new Set<string>();
  return picks
    .filter(pick => {
      if (!allowed.has(pick.id) || seen.has(pick.id)) return false;
      seen.add(pick.id);
      return true;
    })
    .slice(0, RESULT_LIMIT);
}

// Re-read the picked products under the public visibility rules and the stated limits so a
// product archived, unapproved, hidden or repriced after ranking is left out. Cards are built
// from these fresh database fields, never from model output or the earlier candidate rows.
export async function currentCards(
  picks: RankPick[],
  limits: { minPrice?: number; maxPrice?: number; categoryId?: ObjectId },
) {
  if (!picks.length) return [];
  const { collections } = await getDatabase();
  const match: Document = {
    _id: { $in: picks.map(pick => objectId(pick.id)) },
    ...(limits.categoryId && { categoryId: limits.categoryId }),
    ...priceLimit(limits.minPrice, limits.maxPrice),
  };
  const rows = await collections.products
    .aggregate<Card>([...listingPipeline("public", match), projection("public", false)])
    .toArray();
  const fresh = new Map(rows.map(row => [row.id, row]));
  return picks.flatMap(pick => {
    const row = fresh.get(pick.id);
    return row ? [toCard(row, pick.reason)] : [];
  });
}
