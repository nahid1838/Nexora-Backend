import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { catalog } from "../products/products.catalog.js";
import { directory } from "./directory.js";

export const creatorRoutes = Router();

creatorRoutes.get("/", async (request, response) => {
  response.json(await directory(request.query));
});

creatorRoutes.get("/:id", async (request, response) => {
  const { id } = request.params;
  if (!ObjectId.isValid(id)) throw new ApiError(404, "NOT_FOUND", "Store not found.");

  const { collections } = await getDatabase();
  const seller = await collections.users.findOne(
    { _id: new ObjectId(id), role: "Seller", status: "Active" },
    { projection: { "store.name": 1, "store.description": 1, image: 1 } },
  );
  if (!seller?.store) throw new ApiError(404, "NOT_FOUND", "Store not found.");

  // Only pagination comes from the query. The store in the URL owns every listing.
  const { page, pageSize } = request.query;
  const { data: products, meta } = await catalog("public", { sellerId: id, page, pageSize });
  response.json({
    data: {
      id: seller._id.toHexString(),
      name: seller.store.name,
      description: seller.store.description,
      image: seller.image ?? null,
      productCount: meta.total,
      products,
    },
    meta,
  });
});
