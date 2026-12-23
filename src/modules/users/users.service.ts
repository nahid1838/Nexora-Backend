import type { ClientSession, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import type { AccessEdit, ProfileEdit, SellerProfileEdit } from "./users.schema.js";
import { searchTerms } from "../products/products.input.js";
import { updateRating } from "../reviews/ratings.js";

type Database = Awaited<ReturnType<typeof getDatabase>>;
export interface Identity {
  userId: ObjectId;
  sessionId: ObjectId;
}

const activeAdmin = { role: "Admin", status: "Active" } as const;
const denied = () => new ApiError(403, "FORBIDDEN", "Account access changed. Sign in again.");

// Check the session again inside the transaction, after request middleware.
export async function checkSession(db: Database["db"], actor: Identity, session: ClientSession) {
  const found = await db.collection("session").findOne({
    _id: actor.sessionId, userId: actor.userId, expiresAt: { $gt: new Date() },
  }, { session, projection: { _id: 1 } });
  if (!found) throw new ApiError(401, "UNAUTHORIZED", "Sign in again.");
}

const sellerFields = { name: 1, image: 1, phone: 1, bio: 1, role: 1, email: 1, store: 1 };

export async function sellerProfile(userId: ObjectId) {
  const { collections } = await getDatabase();
  const user = await collections.users.findOne(
    { _id: userId, role: "Seller", status: "Active" }, { projection: sellerFields },
  );
  if (!user?.store) throw denied();
  const { _id, ...profile } = user;
  return { ...profile, id: _id.toHexString() };
}

// Product search stores the creator name as tokens. Refresh them in the same transaction.
async function refreshStoreSearch(collections: Database["collections"], sellerId: ObjectId, name: string, session: ClientSession) {
  const products = await collections.products.find({ sellerId, deletedAt: { $exists: false } }, { session }).toArray();
  if (!products.length) return;
  const categories = await collections.categories.find(
    { _id: { $in: products.map(product => product.categoryId) } }, { session, projection: { name: 1 } },
  ).toArray();
  const names = new Map(categories.map(category => [category._id.toHexString(), category.name]));
  await collections.products.bulkWrite(products.map(product => {
    const category = names.get(product.categoryId.toHexString()) ?? "";
    const terms = searchTerms(product, name, category, product.file.type);
    return { updateOne: { filter: { _id: product._id, sellerId }, update: { $set: { searchTerms: terms } } } };
  }), { session });
}

export async function updateProfile(actor: Identity, edit: ProfileEdit | SellerProfileEdit) {
  const { db, client, collections } = await getDatabase();
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    const changes: Record<string, string | Date> = { updatedAt: new Date() };
    const remove: Record<string, ""> = {};
    for (const field of ["name", "image", "phone", "bio"] as const) {
      const value = edit[field];
      if (value === null) remove[field] = "";
      else if (value !== undefined) changes[field] = value;
    }
    if ("store" in edit) {
      const filter = { _id: actor.userId, role: "Seller", status: "Active" } as const;
      const previous = await collections.users.findOne(filter, { session, projection: { "store.name": 1 } });
      if (!previous?.store) throw denied();
      const saved = await collections.users.findOneAndUpdate(filter, {
        $set: { ...changes, store: edit.store }, $unset: remove,
      }, { session, returnDocument: "after", projection: sellerFields });
      if (!saved) throw denied();
      if (previous.store.name !== edit.store.name) {
        await refreshStoreSearch(collections, actor.userId, edit.store.name, session);
      }
      const { _id, ...profile } = saved;
      return { ...profile, id: _id.toHexString() };
    }
    // The only possible owner is the verified user. Never upsert or replace an identity.
    const user = await collections.users.findOneAndUpdate(
      { _id: actor.userId, status: "Active" },
      { $set: changes, $unset: remove },
      { session, returnDocument: "after", projection: { name: 1, image: 1, phone: 1, bio: 1, role: 1 } },
    );
    if (!user) throw denied();
    return { id: user._id.toHexString(), name: user.name, image: user.image, phone: user.phone, bio: user.bio, role: user.role };
  });
}

export async function changeAccess(actor: Identity, targetId: unknown, edit: AccessEdit) {
  if (typeof targetId !== "string" || !/^[a-f0-9]{24}$/i.test(targetId)) {
    throw new ApiError(400, "INVALID_ID", "Invalid user ID.");
  }
  const _id = objectId(targetId);
  const { client, db, collections } = await getDatabase();
  const { users, sellerApplications, reviews } = collections;
  return inTransaction(client, async session => {
    await checkSession(db, actor, session);
    // Write the actor too. A concurrent demotion must cause a retry before granting access.
    const actorWrite = await users.updateOne({ _id: actor.userId, ...activeAdmin },
      { $inc: { accessRevision: 1 } }, { session });
    if (!actorWrite.matchedCount) throw denied();

    const target = await users.findOne({ _id }, { session });
    if (!target) throw new ApiError(404, "NOT_FOUND", "User not found.");
    const role = "role" in edit ? edit.role : target.role;
    const status = "status" in edit ? edit.status : target.status;
    if (target.role === role && target.status === status) {
      throw new ApiError(409, "UNCHANGED", "The account already has this setting.");
    }

    if (target.role === "Admin" && target.status === "Active") {
      // Serialize competing removals on the same document to prevent snapshot write skew.
      const anchor = await users.findOne(activeAdmin, { session, sort: { _id: 1 }, projection: { _id: 1 } });
      if (!anchor) throw denied();
      await users.updateOne({ _id: anchor._id }, { $inc: { accessRevision: 1 } }, { session });
      const other = await users.findOne({ ...activeAdmin, _id: { $ne: _id } }, { session });
      if (!other) throw new ApiError(409, "LAST_ADMIN", "Keep at least one active Admin.");
    }

    if (role === "Seller" && (status === "Active" || "role" in edit)) {
      const approval = await sellerApplications.findOne({ buyerId: _id, status: "Approved" }, { session });
      if (!approval || !target.store) {
        throw new ApiError(409, "APPROVAL_REQUIRED", "An approved seller application and store are required.");
      }
    }
    const now = new Date();
    const audit = "role" in edit
      ? { roleChangedBy: actor.userId, roleChangedAt: now }
      : { statusChangedBy: actor.userId, statusChangedAt: now };
    const result = await users.updateOne({ _id, status: target.status, role: target.role },
      { $set: { role, status, updatedAt: now, ...audit } }, { session });
    if (!result.matchedCount) throw new ApiError(409, "STALE_ACCESS", "Reload this account.");
    await db.collection("session").deleteMany({ userId: _id }, { session });
    // Blocking or restoring an author changes which of its reviews are visible,
    // so refresh every product rating that author feeds in the same change.
    if (status !== target.status) {
      const rated = await reviews.find(
        { buyerId: _id, status: "Visible" }, { session, projection: { productId: 1 } },
      ).toArray();
      for (const review of rated) await updateRating(collections, review.productId, session);
    }
    return { id: _id.toHexString(), role, status };
  });
}
