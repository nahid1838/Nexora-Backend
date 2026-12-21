import { Router } from "express";
import { publicReviews } from "../reviews/reviews.read.js";
import { getDatabase } from "../../database/client.js";
import { listingPipeline, projection } from "../products/products.catalog.js";
import { readPagination } from "../../shared/pagination.js";

export const homeRoutes = Router();

homeRoutes.get("/", async (request, response) => {
  const { page } = readPagination({ page: request.query.creatorPage });
  const limit = request.query.creatorPage === undefined ? 5 : 20;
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
    ...listingPipeline("public", {}),
    { $group: {
      _id: "$sellerId", productCount: { $sum: 1 },
      name: { $first: { $ifNull: ["$seller.store.name", "$seller.name"] } },
      image: { $first: { $ifNull: ["$seller.image", null] } },
    } },
    { $sort: { productCount: -1, _id: -1 } },
    { $skip: (page - 1) * limit },
    { $limit: limit + 1 },
    { $project: { _id: 0, id: { $toString: "$_id" }, name: 1, image: 1, productCount: 1 } },
  ]).toArray();

  const reviewsQuery = collections.reviews.aggregate([...publicReviews(), { $limit: 4 }]).toArray();

  const [trending, creators, reviews] = await Promise.all([trendingQuery, creatorsQuery, reviewsQuery]);
  response.json({ data: { trending, creators: creators.slice(0, limit), moreCreators: creators.length > limit, reviews } });
});
