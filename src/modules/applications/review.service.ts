import type { ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated } from "../../shared/pagination.js";
import { checkSession, type Identity } from "../users/users.service.js";
import type { ReviewInput, reviewFilters } from "./applications.schema.js";
import { applicationSummary } from "./applications.service.js";

const missing = () => new ApiError(404, "NOT_FOUND", "Application not found.");
const stale = () => new ApiError(409, "STALE_APPLICATION", "This application or account changed. Reload before reviewing.");

export async function listApplications(options: ReturnType<typeof reviewFilters>) {
  const { collections } = await getDatabase();
  const { status, page, pageSize } = options;
  const filter = status ? { status } : {};
  const applications = collections.sellerApplications;
  const [rows, total] = await Promise.all([
    applications.find(filter).sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * pageSize).limit(pageSize).toArray(),
    applications.countDocuments(filter),
  ]);
  return paginated(rows.map(applicationSummary), total, options);
}

export async function inspectApplication(_id: ObjectId) {
  const { collections } = await getDatabase();
  const application = await collections.sellerApplications.findOne({ _id });
  if (!application) throw missing();
  return {
    ...applicationSummary(application),
    buyerId: application.buyerId.toHexString(),
    contact: application.contact,
    description: application.description,
    reviewedBy: application.reviewedBy?.toHexString(),
    reviewedAt: application.reviewedAt,
  };
}

export async function reviewApplication(actor: Identity, _id: ObjectId, input: ReviewInput) {
  const { db, client, collections } = await getDatabase();
  const { users, sellerApplications } = collections;

  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // A concurrent block or demotion must invalidate the review.
    const admin = await users.updateOne(
      { _id: actor.userId, role: "Admin", status: "Active" },
      { $inc: { accessRevision: 1 } }, { session },
    );
    if (!admin.matchedCount) throw new ApiError(403, "FORBIDDEN", "Active Admin access required.");

    const application = await sellerApplications.findOne({ _id }, { session });
    if (!application) throw missing();
    const { buyerId, storeName, description } = application;
    if (buyerId.equals(actor.userId)) {
      throw new ApiError(403, "SELF_REVIEW", "You cannot review your own application.");
    }
    if (application.status !== "Pending") throw stale();

    const now = new Date();
    const decision = await sellerApplications.updateOne(
      { _id, status: "Pending" },
      { $set: {
        status: input.status, reviewedBy: actor.userId, reviewedAt: now, updatedAt: now,
        ...(input.reason ? { reason: input.reason } : {}),
      } },
      { session },
    );
    if (!decision.matchedCount) throw stale();

    // Both outcomes require an active Buyer. A failed match rolls back the decision.
    const buyer = { _id: buyerId, role: "Buyer", status: "Active" } as const;
    if (input.status === "Rejected") {
      const result = await users.updateOne(buyer, { $inc: { accessRevision: 1 } }, { session });
      if (!result.matchedCount) throw stale();
      return { id: _id.toHexString(), status: input.status, role: "Buyer" };
    }

    const promotion = await users.updateOne(buyer, {
      $set: {
        role: "Seller", store: { name: storeName, description },
        roleChangedBy: actor.userId, roleChangedAt: now, updatedAt: now,
      },
      $inc: { accessRevision: 1 },
    }, { session });
    if (!promotion.matchedCount) throw stale();
    await db.collection("session").deleteMany({ userId: buyerId }, { session });
    return { id: _id.toHexString(), status: input.status, role: "Seller" };
  });
}
