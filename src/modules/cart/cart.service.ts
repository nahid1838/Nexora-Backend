import type { ClientSession, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { listingPipeline, projection } from "../products/products.catalog.js";
import { checkSession, type Identity } from "../users/users.service.js";

const denied = () => new ApiError(403, "FORBIDDEN", "An active Buyer account is required.");

// Use the same approval, category and active Seller checks as Explore.
export async function cartItems(buyerId: ObjectId, ids: ObjectId[], session?: ClientSession) {
  if (!ids.length) return [];
  const { collections } = await getDatabase();
  const options = session ? { session } : {};
  const listings = await collections.products.aggregate<{
    id: string; name: string; sellerId: string; seller: string; thumbnail: string;
    regular: number; effectivePrice: number; updatedAt: Date;
  }>([
    ...listingPipeline("public", { _id: { $in: ids }, sellerId: { $ne: buyerId } }),
    projection("public", false),
  ], options).toArray();
  const owned = await collections.orders.aggregate<{ _id: ObjectId }>([
    { $match: { buyerId, status: "Completed", "payment.status": "Paid", "items.productId": { $in: ids } } },
    { $unwind: "$items" },
    { $match: { "items.productId": { $in: ids } } },
    { $group: { _id: "$items.productId" } },
  ], options).toArray();
  const licenses = new Set(owned.map(row => row._id.toHexString()));
  const products = new Map(listings.map(item => [item.id, item]));
  return ids.map(value => {
    const id = value.toHexString();
    const product = products.get(id) ?? null;
    const status = licenses.has(id) ? "owned" : product ? "available" : "unavailable";
    return { id, status, product };
  });
}

export async function readCart(buyerId: ObjectId) {
  const { collections } = await getDatabase();
  const buyer = await collections.users.findOne({ _id: buyerId, role: "Buyer", status: "Active" },
    { projection: { cartProductIds: 1 } });
  if (!buyer) throw denied();
  return cartItems(buyerId, buyer.cartProductIds ?? []);
}

export async function changeCart(actor: Identity, id: ObjectId, method: "put" | "delete") {
  const { client, db, collections } = await getDatabase();
  const owner = { _id: actor.userId, role: "Buyer", status: "Active" } as const;
  await inTransaction(client, async session => {
    await checkSession(db, actor, session);
    if (method === "delete") {
      const result = await collections.users.updateOne(owner, { $pull: { cartProductIds: id } }, { session });
      if (!result.matchedCount) throw denied();
      return;
    }

    const [item] = await cartItems(actor.userId, [id], session);
    if (item?.status === "owned") throw new ApiError(409, "OWNED", "You already own this product.");
    if (!item?.product) throw new ApiError(404, "UNAVAILABLE", "This product is unavailable.");

    // A repeated add remains safe even when the 200-item cart is full.
    const result = await collections.users.updateOne({
      ...owner, $or: [{ cartProductIds: id }, { "cartProductIds.199": { $exists: false } }],
    }, { $addToSet: { cartProductIds: id } }, { session });
    if (!result.matchedCount) {
      if (!await collections.users.findOne(owner, { session, projection: { _id: 1 } })) throw denied();
      throw new ApiError(409, "CART_FULL", "Remove a product before adding another. Your cart holds 200 items.");
    }
  });
}
