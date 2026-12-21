import { Router, type RequestHandler } from "express";
import type { ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import { verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { checkSession } from "../users/users.service.js";
import { productId } from "./products.input.js";
import { listingPipeline, projection } from "./products.catalog.js";

// Match Explore visibility rules, then restore the order chosen by the visitor.
async function selectedProducts(ids: ObjectId[]) {
  if (!ids.length) return [];
  const { collections } = await getDatabase();
  const rows = await collections.products.aggregate<{ id: string }>([
    ...listingPipeline("public", { _id: { $in: ids } }),
    { $project: { ...projection("public", false).$project, format: "$file.type" } },
  ]).toArray();
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.map(value => {
    const id = value.toHexString();
    return { id, product: byId.get(id) ?? null };
  });
}

export const compareProducts: RequestHandler = async (request, response) => {
  const raw = request.query.ids;
  if (typeof raw !== "string" || !/^[a-f0-9]{24}(,[a-f0-9]{24}){0,2}$/.test(raw)
    || new Set(raw.split(",")).size !== raw.split(",").length) {
    throw new ApiError(400, "INVALID_SELECTION", "Choose one to three distinct products.");
  }
  const selected = await selectedProducts(raw.split(",").map(value => productId(value)));
  response.json({ data: selected.flatMap(item => item.product ? [item.product] : []) });
};

export const wishlistRoutes = Router();
wishlistRoutes.use(verifyToken, verifyBuyer, (_request, response, next) => {
  response.set("Cache-Control", "private, no-store");
  next();
});

const denied = () => new ApiError(403, "FORBIDDEN", "An active Buyer account is required.");

wishlistRoutes.get("/", async (_request, response) => {
  const { collections } = await getDatabase();
  const account = await collections.users.findOne({
    _id: response.locals.identity.userId, role: "Buyer", status: "Active",
  }, { projection: { wishlistProductIds: 1 } });
  if (!account) throw denied();
  response.json({ data: await selectedProducts((account.wishlistProductIds ?? []).reverse()) });
});

for (const method of ["put", "delete"] as const) {
  wishlistRoutes[method]("/:id", async (request, response) => {
    if (request.body && Object.keys(request.body).length) {
      throw new ApiError(422, "INVALID_INPUT", "Only a product ID is needed.");
    }
    const id = productId(request.params.id);
    const actor = response.locals.identity;
    const owner = { _id: actor.userId, role: "Buyer", status: "Active" } as const;
    const { collections, db, client } = await getDatabase();
    await inTransaction(client, async session => {
      await checkSession(db, actor, session);
      if (method === "delete") {
        const result = await collections.users.updateOne(owner, { $pull: { wishlistProductIds: id } }, { session });
        if (!result.matchedCount) throw denied();
        return;
      }
      const listing = await collections.products.aggregate([
        ...listingPipeline("public", { _id: id }), { $project: { _id: 1 } },
      ], { session }).next();
      if (!listing) throw new ApiError(404, "UNAVAILABLE", "Product unavailable.");
      const result = await collections.users.updateOne({
        ...owner, $or: [{ wishlistProductIds: id }, { "wishlistProductIds.199": { $exists: false } }],
      }, { $addToSet: { wishlistProductIds: id } }, { session });
      if (!result.matchedCount) {
        if (!await collections.users.findOne(owner, { session, projection: { _id: 1 } })) throw denied();
        throw new ApiError(409, "WISHLIST_FULL", "Your wishlist holds 200 products. Remove one to save another.");
      }
    });
    response.sendStatus(204);
  });
}
