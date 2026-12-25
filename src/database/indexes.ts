import type { IndexDescription } from "mongodb";
import type { CollectionName } from "./collections.js";

export const indexes: Record<CollectionName, IndexDescription[]> = {
  users: [
    { key: { email: 1 }, unique: true },
    { key: { role: 1, status: 1, createdAt: -1 } },
    { key: { createdAt: -1, _id: -1 } },
  ],
  categories: [
    { key: { slug: 1 }, unique: true },
    { key: { active: 1, displayOrder: 1, _id: 1 } },
  ],
  products: [
    { key: { sellerId: 1, status: 1, createdAt: -1 } },
    { key: { status: 1, createdAt: -1 } },
    { key: { status: 1, categoryId: 1, effectivePrice: 1, _id: 1 } },
    { key: { status: 1, publishedAt: -1, _id: -1 } },
    { key: { status: 1, totalSales: -1, _id: -1 } },
    { key: { status: 1, searchTerms: 1 } },
  ],
  sellerApplications: [
    {
      key: { buyerId: 1 },
      unique: true,
      partialFilterExpression: { status: { $in: ["Pending", "Approved"] } },
    },
    { key: { buyerId: 1, createdAt: -1, _id: -1 } },
    { key: { status: 1, createdAt: -1, _id: -1 } },
  ],
  orders: [
    { key: { "payment.tranId": 1 }, unique: true },
    {
      key: { "payment.checkoutSessionId": 1 }, unique: true,
      partialFilterExpression: { "payment.checkoutSessionId": { $type: "string" } },
    },
    {
      key: { "payment.paymentIntentId": 1 }, unique: true,
      partialFilterExpression: { "payment.paymentIntentId": { $type: "string" } },
    },
    { key: { buyerId: 1, idempotencyKey: 1 }, unique: true },
    {
      key: { "payment.valId": 1 },
      unique: true,
      partialFilterExpression: { "payment.valId": { $type: "string" } },
    },
    {
      key: { buyerId: 1, "items.productId": 1 },
      unique: true,
      partialFilterExpression: { "payment.status": "Paid" },
    },
    { key: { buyerId: 1, createdAt: -1, _id: -1 } },
    { key: { buyerEmailSnapshot: 1, createdAt: -1 } },
    { key: { status: 1, createdAt: -1 } },
    { key: { createdAt: -1, _id: -1 } },
    { key: { "payment.status": 1, paidAt: -1 } },
    { key: { "items.sellerId": 1, "payment.status": 1, paidAt: -1 } },
  ],
  reviews: [
    { key: { buyerId: 1, productId: 1 }, unique: true },
    { key: { productId: 1, status: 1, createdAt: -1 } },
    { key: { buyerId: 1, updatedAt: -1 } },
    { key: { status: 1, createdAt: -1 } },
    { key: { createdAt: -1, _id: -1 } },
  ],
};
