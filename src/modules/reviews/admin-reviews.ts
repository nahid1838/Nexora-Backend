import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { checkSession, type Identity } from "../users/users.service.js";
import { updateRating } from "./ratings.js";

// Moderation doubles as the audit trail: every review that still exists is listed,
// including the ones an Admin already hid, so a decision can always be read back.
export function adminReviewQuery(query: Record<string, unknown>) {
  const supported = ["page", "pageSize"];
  if (Object.keys(query).some(key => !supported.includes(key))) {
    throw new ApiError(400, "INVALID_QUERY", "Only page and pageSize are supported.");
  }
  return readPagination(query);
}

// Hiding a review must say why, on the same 1–1,500 rule as application feedback.
export function moderationReason(body: unknown) {
  const input = z.strictObject({ reason: z.string().trim().min(1).max(1500) }).safeParse(body);
  if (!input.success) throw new ApiError(422, "INVALID_REASON", "Give a moderation reason of 1–1,500 characters.");
  return input.data.reason;
}

type Stored = {
  id: string;
  productId: string;
  product: string;
  reviewer: string;
  rating: number;
  comment: string;
  status: "Visible" | "Deleted" | "Moderated";
  createdAt: Date;
  moderatedAt: Date | null;
  moderationReason: string | null;
};

type Facet = { rows: Stored[]; count: { total: number }[] };

export async function listAdminReviews(query: Record<string, unknown>) {
  const options = adminReviewQuery(query);
  const { page, pageSize } = options;
  const { collections } = await getDatabase();
  const result = await collections.reviews.aggregate<Facet>([
    // Buyer-withdrawn reviews are gone for everyone; moderated ones stay for Admins.
    { $match: { deletedAt: { $exists: false } } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $lookup: {
      from: "products", localField: "productId", foreignField: "_id",
      pipeline: [{ $project: { title: 1 } }], as: "listing",
    } },
    { $unwind: "$listing" },
    // Unlike the seller list, a blocked reviewer keeps their identity here.
    { $lookup: {
      from: "users", localField: "buyerId", foreignField: "_id",
      pipeline: [{ $project: { name: 1 } }], as: "author",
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
          rating: 1, comment: 1, status: 1, createdAt: 1,
          moderatedAt: { $ifNull: ["$moderatedAt", null] },
          moderationReason: { $ifNull: ["$moderationReason", null] },
        } },
      ],
      count: [{ $count: "total" }],
    } },
  ]).next();
  const rows = (result?.rows ?? []).map(row => ({ ...row, createdAt: row.createdAt.toISOString() }));
  return paginated(rows, result?.count[0]?.total ?? 0, options);
}

function readReviewId(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new ApiError(400, "INVALID_ID", "Invalid review ID.");
  }
  return objectId(value);
}

export async function moderateReview(actor: Identity, value: unknown, reason: string) {
  const _id = readReviewId(value);
  const { client, db, collections } = await getDatabase();
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // The route already verified Admin; re-reading inside the transaction means a
    // role change racing this request can never land the write.
    const admin = await collections.users.findOne(
      { _id: actor.userId, role: "Admin", status: "Active" },
      { projection: { _id: 1 }, session },
    );
    if (!admin) throw new ApiError(403, "FORBIDDEN", "Active Admin access required.");
    const review = await collections.reviews.findOne({ _id }, { session });
    if (!review) throw new ApiError(404, "NOT_FOUND", "Review not found.");
    if (review.status !== "Visible") {
      throw new ApiError(409, "ALREADY_MODERATED", "This review was already moderated or removed.");
    }
    // The validator pairs Moderated with who, when and why — set all three together.
    await collections.reviews.updateOne(
      { _id, status: "Visible" },
      { $set: {
        status: "Moderated",
        moderatedBy: actor.userId,
        moderatedAt: new Date(),
        moderationReason: reason,
      } },
      { session },
    );
    // The product summary must drop the review the moment it stops being visible.
    await updateRating(collections, review.productId, session);
    return { id: review._id.toHexString(), status: "Moderated" as const };
  });
}
