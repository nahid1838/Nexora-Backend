import { Router } from "express";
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

  const reviewsQuery = collections.reviews.aggregate([
    { $match: { status: "Visible", deletedAt: { $exists: false } } },
    { $sort: { createdAt: -1, _id: -1 } },
    // The linked order must belong to this reviewer and include this product.
    { $lookup: {
      from: "orders", localField: "orderId", foreignField: "_id", as: "purchase",
      let: { reviewer: "$buyerId", product: "$productId" },
      pipeline: [
        { $match: { status: "Completed", "payment.status": "Paid", $expr: { $and: [
          { $eq: ["$buyerId", "$$reviewer"] },
          { $in: ["$$product", "$items.productId"] },
        ] } } },
        { $project: { _id: 1 } },
      ],
    } },
    { $unwind: "$purchase" },
    { $lookup: {
      from: "products", localField: "productId", foreignField: "_id", as: "listing",
      pipeline: [...listingPipeline("public", {}), { $project: { title: 1, sellerId: 1 } }],
    } },
    { $unwind: "$listing" },
    { $match: { $expr: { $ne: ["$buyerId", "$listing.sellerId"] } } },
    { $lookup: {
      from: "users", localField: "buyerId", foreignField: "_id", as: "author",
      pipeline: [{ $match: { status: "Active" } }, { $project: { name: 1 } }],
    } },
    { $unwind: "$author" },
    { $limit: 4 },
    { $project: {
      _id: 0, id: { $toString: "$_id" }, reviewer: "$author.name",
      product: "$listing.title", rating: 1, comment: 1,
    } },
  ]).toArray();

  const [trending, creators, reviews] = await Promise.all([trendingQuery, creatorsQuery, reviewsQuery]);
  response.json({ data: { trending, creators: creators.slice(0, limit), moreCreators: creators.length > limit, reviews } });
});
