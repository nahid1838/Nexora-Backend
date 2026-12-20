import { Router } from "express";
import { getDatabase } from "../../database/client.js";

export const categoryRoutes = Router();

export const categoryPipeline = [
  { $match: { active: true } },
  { $sort: { displayOrder: 1, _id: 1 } },
  { $lookup: {
    from: "products", localField: "_id", foreignField: "categoryId",
    pipeline: [
      { $match: { status: "Approved", deletedAt: { $exists: false } } },
      { $lookup: {
        from: "users", localField: "sellerId", foreignField: "_id", as: "seller",
        pipeline: [{ $match: { role: "Seller", status: "Active" } }, { $project: { _id: 1 } }],
      } },
      { $match: { "seller.0": { $exists: true } } },
      { $count: "count" },
    ],
    as: "approved",
  } },
  { $project: {
    _id: 0, id: { $toString: "$_id" }, name: 1, slug: 1,
    productCount: { $ifNull: [{ $first: "$approved.count" }, 0] },
  } },
];

categoryRoutes.get("/", async (_request, response) => {
  const { collections } = await getDatabase();
  const data = await collections.categories.aggregate(categoryPipeline).toArray();
  response.json({ data });
});
