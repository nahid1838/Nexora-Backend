import type { Document, ObjectId } from "mongodb";
import { listingPipeline } from "../products/products.catalog.js";

// Home and product pages use the same paid-order and public listing checks.
export function publicReviews(productId?: ObjectId): Document[] {
  return [
    { $match: { ...(productId && { productId }), status: "Visible", deletedAt: { $exists: false } } },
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
    { $project: {
      _id: 0, id: { $toString: "$_id" }, reviewer: "$author.name",
      product: "$listing.title", rating: 1, comment: 1,
    } },
  ];
}

export function buyerReviews(buyerId: ObjectId, productId?: ObjectId): Document[] {
  return [
    { $match: { buyerId, status: "Visible", ...(productId && { productId }) } },
    { $sort: { updatedAt: -1, _id: -1 } },
    { $lookup: {
      from: "orders", localField: "orderId", foreignField: "_id", as: "purchase",
      pipeline: [
        { $match: { buyerId, status: "Completed", "payment.status": "Paid" } },
        { $project: { "items.title": 1, "items.productId": 1 } },
      ],
    } },
    { $unwind: "$purchase" },
    { $unwind: "$purchase.items" },
    { $match: { $expr: { $eq: ["$purchase.items.productId", "$productId"] } } },
    { $project: {
      _id: 0, id: { $toString: "$_id" }, productId: { $toString: "$productId" },
      product: "$purchase.items.title", rating: 1, comment: 1, updatedAt: 1,
    } },
  ];
}
