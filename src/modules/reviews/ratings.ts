import type { ClientSession, ObjectId } from "mongodb";
import type { Marketplace } from "../../database/collections.js";
import { ApiError } from "../../shared/errors/ApiError.js";

// Every surface that shows another member's review applies one rule: Visible,
// not withdrawn, and an author who is still Active. Keeping the denormalized
// product rating on that rule means cards, filters, the Seller overview and the
// review lists agree the moment an account is blocked or restored.
export async function updateRating(db: Marketplace, productId: ObjectId, session: ClientSession) {
  const stats = await db.reviews.aggregate<{ ratingCount: number; averageRating: number }>([
    { $match: { productId, status: "Visible", deletedAt: { $exists: false } } },
    { $lookup: {
      from: "users", localField: "buyerId", foreignField: "_id",
      pipeline: [{ $match: { status: "Active" } }, { $project: { _id: 1 } }], as: "author",
    } },
    { $unwind: "$author" },
    { $group: { _id: null, ratingCount: { $sum: 1 }, averageRating: { $avg: "$rating" } } },
  ], { session }).next();
  // Unrated products have no averageRating field.
  const update = stats
    ? { $set: { ratingCount: stats.ratingCount, averageRating: stats.averageRating } }
    : { $set: { ratingCount: 0 }, $unset: { averageRating: "" as const } };
  const result = await db.products.updateOne({ _id: productId }, update, { session });
  if (!result.matchedCount) throw new ApiError(404, "NOT_FOUND", "Product unavailable.");
}
