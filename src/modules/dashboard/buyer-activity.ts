import type { Long, ObjectId } from "mongodb";
import type { Marketplace } from "../../database/collections.js";
import { moneyToNumber } from "../../database/values.js";

type Activity = {
  totals: { purchaseCount: number; totalSpent: Long; downloadableItems: number }[];
  purchases: { orderId: ObjectId; title: string; itemCount: number; total: Long; paidAt: Date }[];
  downloads: { orderId: ObjectId; productId: ObjectId; title: string; accessedAt: Date }[];
};

export async function buyerActivity({ orders, reviews }: Marketplace, buyerId: ObjectId) {
  const recentLimit = 4;
  const [summary, reviewCount] = await Promise.all([
    orders.aggregate<Activity>([
      { $match: { buyerId, status: "Completed", "payment.status": "Paid" } },
      // Keep totals at order level. Only the access list needs a row per purchase line.
      { $facet: {
        totals: [{ $group: {
          _id: null, purchaseCount: { $sum: 1 }, totalSpent: { $sum: "$total" },
          // The paid-license index and order validator ensure one line per Buyer/product.
          downloadableItems: { $sum: { $size: "$items" } },
        } }],
        purchases: [
          { $sort: { paidAt: -1, _id: -1 } },
          { $limit: recentLimit },
          { $project: {
            _id: 0, orderId: "$_id", title: { $arrayElemAt: ["$items.title", 0] },
            itemCount: { $size: "$items" }, total: 1, paidAt: 1,
          } },
        ],
        downloads: [
          { $unwind: "$items" },
          { $match: { "items.lastAccessedAt": { $type: "date" } } },
          { $sort: { "items.lastAccessedAt": -1, _id: -1, "items.productId": 1 } },
          { $limit: recentLimit },
          { $project: {
            _id: 0, orderId: "$_id", productId: "$items.productId",
            title: "$items.title", accessedAt: "$items.lastAccessedAt",
          } },
        ],
      } },
    ]).next(),
    reviews.countDocuments({ buyerId, status: "Visible" }),
  ]);
  const totals = summary?.totals[0];
  return {
    purchaseCount: totals?.purchaseCount ?? 0,
    totalSpent: totals ? moneyToNumber(totals.totalSpent) : 0,
    downloadableItems: totals?.downloadableItems ?? 0,
    reviewCount,
    purchases: summary?.purchases.map(order => ({ ...order, total: moneyToNumber(order.total) })) ?? [],
    downloads: summary?.downloads ?? [],
  };
}
