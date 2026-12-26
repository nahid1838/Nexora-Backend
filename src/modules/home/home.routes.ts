import { Router } from "express";
import { publicReviews } from "../reviews/reviews.read.js";
import { getDatabase } from "../../database/client.js";
import { listingPipeline, projection } from "../products/products.catalog.js";
import { creatorFields, creatorGroups } from "../creators/directory.js";

export const homeRoutes = Router();

homeRoutes.get("/", async (_request, response) => {
  const { collections } = await getDatabase();

  // Count paid lines once per product, then exclude listings that are no longer public.
  const trendingQuery = collections.orders.aggregate([
    { $match: { status: "Completed", "payment.status": "Paid" } },
    { $unwind: "$items" },
    { $group: { _id: "$items.productId", sales: { $sum: "$items.quantity" } } },
    { $sort: { sales: -1, _id: -1 } },
    { $lookup: {
      from: "products", localField: "_id", foreignField: "_id", as: "listing",
      pipeline: [
        ...listingPipeline("public", {}),
        projection("public", false),
      ],
    } },
    { $unwind: "$listing" },
    { $limit: 4 },
    { $replaceWith: "$listing" },
  ]).toArray();

  const creatorsQuery = collections.products.aggregate([
    ...creatorGroups(),
    { $sort: { productCount: -1, _id: -1 } },
    { $limit: 5 },
    creatorFields,
  ]).toArray();

  const reviewsQuery = collections.reviews.aggregate([...publicReviews(), { $limit: 4 }]).toArray();

  const [trending, creators, reviews] = await Promise.all([trendingQuery, creatorsQuery, reviewsQuery]);
  response.json({ data: { trending, creators, reviews } });
});
