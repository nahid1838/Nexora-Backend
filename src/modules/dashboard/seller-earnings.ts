import type { Document, Long, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { moneyToNumber } from "../../database/values.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { registrationMonths } from "./dashboard.service.js";
import { sellerAnalytics } from "./seller-analytics.js";

type Options = ReturnType<typeof readPagination>;

type Stored = { reference: string; date?: Date; gross: Long; fee: Long; share: Long };
type Facet = { rows: Stored[]; count: { total: number }[] };

export type Transaction = {
  date: string | null;
  reference: string;
  gross: number;
  fee: number;
  share: number;
};

// The withdrawable balance is not tracked, so it is never inferred.
export type EarningsSummary = {
  units: number;
  gross: number;
  commission: number;
  net: number;
  availableBalance: null;
  monthly: { month: string; units: number; gross: number; commission: number; net: number }[];
};

// One row per verified order. Only this Seller's own lines are summed.
export function transactionPipeline(sellerId: ObjectId, options: Options): Document[] {
  const { page, pageSize } = options;
  return [
    { $match: { status: "Completed", "payment.status": "Paid", "items.sellerId": sellerId } },
    { $unwind: "$items" },
    { $match: { "items.sellerId": sellerId } },
    { $group: {
      _id: "$_id",
      date: { $max: "$paidAt" },
      gross: { $sum: "$items.paidAmount" },
      fee: { $sum: "$items.commission" },
      share: { $sum: "$items.net" },
    } },
    { $sort: { date: -1, _id: -1 } },
    { $facet: {
      rows: [
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize },
        { $project: { _id: 0, reference: { $toString: "$_id" }, date: 1, gross: 1, fee: 1, share: 1 } },
      ],
      count: [{ $count: "total" }],
    } },
  ];
}

export function transaction(row: Stored): Transaction {
  return {
    date: row.date ? row.date.toISOString() : null,
    reference: row.reference,
    gross: moneyToNumber(row.gross),
    fee: moneyToNumber(row.fee),
    share: moneyToNumber(row.share),
  };
}

// Reuse the approved 15.01 aggregation so both screens report identical amounts.
export async function sellerEarningsSummary(sellerId: ObjectId): Promise<EarningsSummary> {
  const { collections } = await getDatabase();
  const analytics = await sellerAnalytics(collections, sellerId, registrationMonths(new Date()));
  return {
    units: analytics.units,
    gross: analytics.gross,
    commission: analytics.commission,
    net: analytics.net,
    availableBalance: null,
    monthly: analytics.monthly,
  };
}

export async function sellerTransactions(sellerId: ObjectId, options: Options) {
  const { collections } = await getDatabase();
  const result = await collections.orders.aggregate<Facet>(transactionPipeline(sellerId, options)).next();
  const rows = (result?.rows ?? []).map(transaction);
  return paginated(rows, result?.count[0]?.total ?? 0, options);
}
