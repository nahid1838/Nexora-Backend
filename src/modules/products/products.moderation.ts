import type { ObjectId } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import type { Product } from "../../database/types.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { checkSession, type Identity } from "../users/users.service.js";
import { activeCategory } from "./products.service.js";

const revision = z.int().positive();
const decision = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("Approved"), revision }),
  z.strictObject({ status: z.literal("Rejected"), revision, reason: z.string().trim().min(1).max(1500) }),
  z.strictObject({ status: z.literal("Archived"), revision }),
]);
const deletion = z.strictObject({ revision });
type Action = z.infer<typeof decision> | { status: "Deleted"; revision: number };

export function parseDecision(body: unknown): Action {
  const result = decision.safeParse(body);
  if (!result.success) {
    throw new ApiError(422, "INVALID_DECISION", "Provide the status and current revision. Rejection requires a reason of up to 1,500 characters.");
  }
  return result.data;
}

export function parseDeletion(body: unknown): Action {
  const result = deletion.safeParse(body);
  if (!result.success) throw new ApiError(422, "INVALID_REVISION", "Provide the current product revision.");
  return { status: "Deleted", revision: result.data.revision };
}

const stale = () => new ApiError(409, "STALE_PRODUCT", "Reload this product before making a decision.");

export function checkDecision(product: Product, adminId: ObjectId, action: Action) {
  if (product.sellerId.equals(adminId)) {
    throw new ApiError(403, "SELF_REVIEW", "You cannot moderate your own product.");
  }
  if (product.revision !== action.revision) throw stale();
  if (action.status === "Deleted") return;
  if (action.status === "Archived" ? product.status === "Archived" : product.status !== "Pending") {
    throw stale();
  }
}

export async function moderateProduct(actor: Identity, _id: ObjectId, action: Action) {
  const { client, db, collections } = await getDatabase();
  const { users, products, categories } = collections;
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // Serialize this decision with concurrent Admin role or account changes.
    const admin = await users.updateOne(
      { _id: actor.userId, role: "Admin", status: "Active" },
      { $inc: { accessRevision: 1 } }, { session },
    );
    if (!admin.matchedCount) throw new ApiError(403, "FORBIDDEN", "Active Admin access required.");

    const product = await products.findOne({ _id, deletedAt: { $exists: false } }, { session });
    if (!product) throw new ApiError(404, "NOT_FOUND", "Product not found.");
    checkDecision(product, actor.userId, action);

    const now = new Date();
    const changes: Partial<Product> = {
      reviewedAt: now, reviewedBy: actor.userId, updatedAt: now,
      status: action.status === "Deleted" ? "Archived" : action.status,
    };
    if (action.status === "Approved") {
      await activeCategory(categories, product.categoryId, session);
      const seller = await users.updateOne(
        { _id: product.sellerId, status: "Active", role: "Seller" },
        { $inc: { accessRevision: 1 } }, { session },
      );
      if (!seller.matchedCount) throw new ApiError(409, "INACTIVE_SELLER", "An active Seller is required.");
      changes.publishedAt = now;
    } else if (action.status === "Rejected") {
      changes.rejectionReason = action.reason;
    } else {
      changes.archivedAt = product.archivedAt ?? now;
      if (action.status === "Deleted") changes.deletedAt = now;
    }

    const result = await products.updateOne(
      { _id, revision: action.revision, status: product.status, deletedAt: { $exists: false } },
      { $set: changes, $inc: { revision: 1 } }, { session },
    );
    if (!result.matchedCount) throw stale();

    // Keep the listing record and every purchased version. Only clear shopping lists.
    if (action.status === "Deleted") {
      await users.updateMany(
        { $or: [{ cartProductIds: _id }, { wishlistProductIds: _id }] },
        { $pull: { cartProductIds: _id, wishlistProductIds: _id } }, { session },
      );
    }
    return { id: _id.toHexString(), status: action.status, revision: action.revision + 1 };
  });
}
