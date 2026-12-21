import { MongoServerError, ObjectId, type ClientSession } from "mongodb";
import { getDatabase } from "../../database/client.js";
import type { Marketplace } from "../../database/collections.js";
import { inTransaction } from "../../database/transactions.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { checkSession, type Identity } from "../users/users.service.js";

type Feedback = { rating: number; comment: string };
type Action =
  | { kind: "create"; productId: ObjectId; feedback: Feedback }
  | { kind: "edit"; reviewId: ObjectId; feedback: Partial<Feedback> }
  | { kind: "delete"; reviewId: ObjectId };

const duplicate = () => new ApiError(409, "ALREADY_REVIEWED", "You already reviewed this product. Edit your review instead.");

async function updateRating(db: Marketplace, productId: ObjectId, session: ClientSession) {
  const stats = await db.reviews.aggregate<{ ratingCount: number; averageRating: number }>([
    { $match: { productId, status: "Visible" } },
    { $group: { _id: null, ratingCount: { $sum: 1 }, averageRating: { $avg: "$rating" } } },
  ], { session }).next();
  // Unrated products have no averageRating field.
  const update = stats
    ? { $set: { ratingCount: stats.ratingCount, averageRating: stats.averageRating } }
    : { $set: { ratingCount: 0 }, $unset: { averageRating: "" as const } };
  const result = await db.products.updateOne({ _id: productId }, update, { session });
  if (!result.matchedCount) throw new ApiError(404, "NOT_FOUND", "Product unavailable.");
}

export async function writeReview(actor: Identity, action: Action) {
  const { client, db, collections } = await getDatabase();
  const { users, reviews, orders, products } = collections;
  const buyerId = actor.userId;
  try {
    return await inTransaction(client, async session => {
      await checkSession(db, actor, session);
      const buyer = await users.updateOne({ _id: buyerId, status: "Active", role: "Buyer" },
        { $inc: { accessRevision: 1 } }, { session });
      if (!buyer.matchedCount) throw new ApiError(403, "FORBIDDEN", "Buyer access required.");

      const current = action.kind === "create"
        ? await reviews.findOne({ buyerId, productId: action.productId }, { session })
        : await reviews.findOne({ buyerId, _id: action.reviewId, status: "Visible" }, { session });
      const productId = action.kind === "create" ? action.productId : current?.productId;
      if (!productId) throw new ApiError(404, "NOT_FOUND", "Review unavailable.");
      if (current?.status === "Moderated") throw new ApiError(403, "MODERATED", "This review was removed by moderation.");
      if (action.kind === "create" && current?.status === "Visible") throw duplicate();

      // Ownership and the purchase reference come exclusively from the database.
      const order = await orders.findOne({
        buyerId, status: "Completed", "payment.status": "Paid",
        ...(current && { _id: current.orderId }),
        items: { $elemMatch: { productId, sellerId: { $ne: buyerId } } },
      }, { session, projection: { _id: 1 } });
      if (!order) throw new ApiError(403, "PURCHASE_REQUIRED", "A verified purchase is required to review this product.");
      const product = await products.findOne({ _id: productId, sellerId: { $ne: buyerId } },
        { session, projection: { _id: 1 } });
      if (!product) throw new ApiError(404, "NOT_FOUND", "Product unavailable.");

      const now = new Date();
      const _id = current?._id ?? new ObjectId();
      if (action.kind === "create") {
        const record = {
          _id, buyerId, productId, orderId: order._id, ...action.feedback,
          status: "Visible" as const, createdAt: now, updatedAt: now,
        };
        // Reuse a voluntarily deleted record to preserve the unique Buyer/product pair.
        if (current) await reviews.replaceOne({ _id, buyerId, status: "Deleted" }, record, { session });
        else await reviews.insertOne(record, { session });
      } else if (action.kind === "edit") {
        await reviews.updateOne({ _id, buyerId, status: "Visible" },
          { $set: { ...action.feedback, updatedAt: now } }, { session });
      } else {
        await reviews.updateOne({ _id, buyerId, status: "Visible" },
          { $set: { status: "Deleted", deletedAt: now, updatedAt: now } }, { session });
      }
      await updateRating(collections, productId, session);
      return { id: _id.toHexString() };
    });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) throw duplicate();
    throw error;
  }
}
