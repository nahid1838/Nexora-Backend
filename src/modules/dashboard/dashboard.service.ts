import type { Long, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import type { Product, User } from "../../database/types.js";
import { moneyToNumber } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { findOwnApplication } from "../applications/applications.repository.js";
import { buyerActivity } from "./buyer-activity.js";
import { sellerAnalytics } from "./seller-analytics.js";

export async function buyerOverview(buyerId: ObjectId) {
  const { collections } = await getDatabase();
  const [buyer, application, activity] = await Promise.all([
    collections.users.findOne({ _id: buyerId, role: "Buyer", status: "Active" }, {
      projection: { name: 1, email: 1, emailVerified: 1, image: 1, phone: 1, bio: 1, createdAt: 1 },
    }),
    findOwnApplication(buyerId),
    buyerActivity(collections, buyerId),
  ]);
  if (!buyer) throw new ApiError(403, "FORBIDDEN", "Buyer account unavailable.");

  return {
    name: buyer.name, email: buyer.email, emailVerified: buyer.emailVerified,
    image: buyer.image ?? null, phone: buyer.phone ?? null, bio: buyer.bio ?? null,
    joinedAt: buyer.createdAt, applicationStatus: application?.status ?? null,
    activity,
  };
}

export async function sellerOverview(sellerId: ObjectId) {
  const { collections } = await getDatabase();
  // Match the Seller's full inventory, including archived listings, in one query.
  const inventory = collections.products.aggregate<{ _id: Product["status"]; count: number }>([
    { $match: { sellerId, deletedAt: { $exists: false } } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]).toArray();

  const [rows, analytics] = await Promise.all([
    inventory, sellerAnalytics(collections, sellerId, registrationMonths(new Date())),
  ]);
  const counts = { Approved: 0, Pending: 0, Rejected: 0, Archived: 0 };
  let total = 0;
  for (const row of rows) {
    counts[row._id] = row.count;
    total += row.count;
  }
  return { products: { total, counts }, analytics };
}

const timeZone = "Asia/Dhaka";

// Both dashboards use the same six calendar months, including around New Year.
export function registrationMonths(now: Date) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "numeric" }).formatToParts(now);
  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  return Array.from({ length: 6 }, (_, i) =>
    new Date(Date.UTC(year, month - 6 + i, 1)).toISOString().slice(0, 7));
}

type UserCounts = {
  roles: { _id: User["role"]; count: number }[];
  registrations: { _id: string; count: number }[];
};

type CategoryCount = { name: string; count: number; pending: number };

// Verified money comes only from Completed orders whose payment settled as Paid.
type VerifiedSales = {
  totals: { _id: null; gross: Long; commission: Long }[];
  monthly: { _id: string; units: number; gross: Long }[];
};

export async function adminOverview() {
  const { collections } = await getDatabase();
  const now = new Date();
  const months = registrationMonths(now);
  const [users, categories, pendingApplications, totalOrders, verified] = await Promise.all([
    collections.users.aggregate<UserCounts>([
      { $facet: {
        roles: [{ $group: { _id: "$role", count: { $sum: 1 } } }],
        registrations: [
          { $match: { createdAt: { $gte: new Date(months[0] + "-01T00:00:00+06:00"), $lte: now } } },
          { $group: {
            _id: { $dateToString: { date: "$createdAt", format: "%Y-%m", timezone: timeZone } },
            count: { $sum: 1 },
          } },
        ],
      } },
    ]).next(),
    collections.products.aggregate<CategoryCount>([
      { $match: { deletedAt: { $exists: false } } },
      { $group: {
        _id: "$categoryId", count: { $sum: 1 },
        pending: { $sum: { $cond: [{ $eq: ["$status", "Pending"] }, 1, 0] } },
      } },
      { $lookup: { from: "categories", localField: "_id", foreignField: "_id", as: "category" } },
      { $project: {
        _id: 0, count: 1, pending: 1,
        name: { $ifNull: [{ $first: "$category.name" }, "Uncategorized"] },
      } },
      { $sort: { count: -1, name: 1 } },
    ]).toArray(),
    collections.sellerApplications.countDocuments({ status: "Pending" }),
    // A mixed order counts once as an order, whatever its number of lines.
    collections.orders.countDocuments(),
    collections.orders.aggregate<VerifiedSales>([
      { $match: { status: "Completed", "payment.status": "Paid" } },
      { $unwind: "$items" },
      { $set: { month: { $dateToString: { date: "$paidAt", format: "%Y-%m", timezone: timeZone } } } },
      { $facet: {
        totals: [{ $group: { _id: null, gross: { $sum: "$items.paidAmount" }, commission: { $sum: "$items.commission" } } }],
        monthly: [
          { $match: { month: { $in: months } } },
          { $group: { _id: "$month", units: { $sum: "$items.quantity" }, gross: { $sum: "$items.paidAmount" } } },
        ],
      } },
    ]).next(),
  ]);

  const roles = { Buyer: 0, Seller: 0, Admin: 0 };
  for (const row of users?.roles ?? []) roles[row._id] = row.count;
  const totals = verified?.totals[0];
  return {
    totalUsers: roles.Buyer + roles.Seller + roles.Admin,
    roles,
    totalProducts: categories.reduce((total, row) => total + row.count, 0),
    pendingProducts: categories.reduce((total, row) => total + row.pending, 0),
    pendingApplications,
    totalOrders,
    totalSales: totals ? moneyToNumber(totals.gross) : 0,
    totalEarnings: totals ? moneyToNumber(totals.commission) : 0,
    categories: categories.map(({ name, count }) => ({ name, count })),
    registrations: months.map(month => ({
      month, count: users?.registrations.find(row => row._id === month)?.count ?? 0,
    })),
    sales: months.map(month => {
      const row = verified?.monthly.find(item => item._id === month);
      return { month, units: row?.units ?? 0, gross: row ? moneyToNumber(row.gross) : 0 };
    }),
  };
}
