import type { Document, Long, ObjectId } from "mongodb";
import type { Marketplace } from "../../database/collections.js";
import { moneyToNumber } from "../../database/values.js";

type Amounts = { units: number; gross: Long; commission: Long; net: Long };
type Ratings = { averageRating: number | null; reviewCount: number };
type Summary = {
  totals: (Amounts & Ratings)[];
  monthly: (Amounts & { _id: string })[];
  bestSellers: (Amounts & Ratings & { _id: ObjectId; title: string })[];
  recentSales: { title: string; paidAt: Date; gross: Long }[];
  recentReviews: { title: string; rating: number; comment: string; createdAt: Date }[];
};

// Use the actual discounted prices and rounded commission recorded at checkout.
const amounts = {
  units: { $sum: "$items.quantity" },
  gross: { $sum: "$items.paidAmount" },
  commission: { $sum: "$items.commission" },
  net: { $sum: "$items.net" },
};
const ratings = {
  averageRating: { $avg: "$review.rating" },
  reviewCount: { $sum: { $cond: [{ $isNumber: "$review.rating" }, 1, 0] } },
};

export function sellerPipeline(sellerId: ObjectId, months: string[]): Document[] {
  return [
    { $match: { status: "Completed", "payment.status": "Paid", "items.sellerId": sellerId } },
    { $unwind: "$items" },
    // An order may also contain other sellers' lines.
    { $match: { "items.sellerId": sellerId } },
    { $lookup: {
      from: "reviews", localField: "items.productId", foreignField: "productId", as: "feedback",
      let: { buyer: "$buyerId", order: "$_id" },
      pipeline: [
        { $match: { status: "Visible", deletedAt: { $exists: false }, $expr: { $and: [
          { $eq: ["$buyerId", "$$buyer"] }, { $eq: ["$orderId", "$$order"] },
        ] } } },
        // A blocked author has no visible identity anywhere, so the count, the
        // average and the recent list must drop the review with the pages.
        { $lookup: {
          from: "users", localField: "buyerId", foreignField: "_id",
          pipeline: [{ $match: { status: "Active" } }, { $project: { _id: 1 } }], as: "author",
        } },
        { $unwind: "$author" },
        { $project: { rating: 1, comment: 1, createdAt: 1 } },
      ],
    } },
    // One paid license has at most one review. Keep unreviewed sales in all totals.
    { $set: {
      review: { $arrayElemAt: ["$feedback", 0] },
      month: { $dateToString: { date: "$paidAt", format: "%Y-%m", timezone: "Asia/Dhaka" } },
    } },
    { $facet: {
      totals: [{ $group: { _id: null, ...amounts, ...ratings } }],
      monthly: [
        { $match: { month: { $in: months } } },
        { $group: { _id: "$month", ...amounts } },
      ],
      bestSellers: [
        { $group: {
          _id: "$items.productId", ...amounts, ...ratings,
          title: { $top: { sortBy: { paidAt: -1, _id: -1 }, output: "$items.title" } },
        } },
        { $sort: { units: -1, gross: -1, _id: 1 } }, { $limit: 5 },
      ],
      recentSales: [
        { $sort: { paidAt: -1, _id: -1, "items.productId": 1 } }, { $limit: 4 },
        { $project: { _id: 0, title: "$items.title", paidAt: 1, gross: "$items.paidAmount" } },
      ],
      recentReviews: [
        { $match: { "review.rating": { $exists: true } } },
        { $sort: { "review.createdAt": -1, "review._id": -1 } }, { $limit: 4 },
        { $project: {
          _id: 0, title: "$items.title", createdAt: "$review.createdAt",
          rating: "$review.rating", comment: "$review.comment",
        } },
      ],
    } },
  ];
}

function values(row?: Amounts) {
  return row ? {
    units: row.units, gross: moneyToNumber(row.gross),
    commission: moneyToNumber(row.commission), net: moneyToNumber(row.net),
  } : { units: 0, gross: 0, commission: 0, net: 0 };
}

export async function sellerAnalytics(db: Marketplace, sellerId: ObjectId, months: string[]) {
  const result = await db.orders.aggregate<Summary>(sellerPipeline(sellerId, months)).next();
  if (!result) throw new Error("Seller summary unavailable");
  const total = result.totals[0];
  return {
    ...values(total), averageRating: total?.averageRating ?? null, reviewCount: total?.reviewCount ?? 0,
    monthly: months.map(month => ({ month, ...values(result.monthly.find(row => row._id === month)) })),
    bestSellers: result.bestSellers.map(row => ({
      productId: row._id.toHexString(), title: row.title, ...values(row),
      averageRating: row.averageRating, reviewCount: row.reviewCount,
    })),
    recentSales: result.recentSales.map(row => ({ ...row, gross: moneyToNumber(row.gross) })),
    recentReviews: result.recentReviews,
  };
}
