import type { Document, Long, ObjectId } from "mongodb";
import { getDatabase } from "../../database/client.js";
import { moneyToNumber } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";

type Options = ReturnType<typeof readPagination>;
type Range = { from?: Date; to?: Date };
export type SalesQuery = Range & { q: string };

type Stored = {
  orderId: string;
  paidAt?: Date;
  title: string;
  quantity: number;
  gross: Long;
  commission: Long;
  net: Long;
};

type Facet = { rows: Stored[]; count: { total: number }[] };

export type SaleLine = {
  orderId: string;
  paidAt: string | null;
  title: string;
  quantity: number;
  gross: number;
  commission: number;
  net: number;
};

const day = /^\d{4}-\d{2}-\d{2}$/;
const dhaka = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" });

// Day boundaries in Asia/Dhaka so a filter matches the seller's calendar day.
export function dayStart(value: string) {
  return new Date(value + "T00:00:00+06:00");
}

// The last millisecond of the same Dhaka calendar day.
export function dayEnd(start: Date) {
  return new Date(start.getTime() + 86_399_999);
}

function calendarDay(value: unknown, field: string) {
  if (typeof value !== "string" || !day.test(value)) {
    throw new ApiError(400, "INVALID_DATE", `${field} must use YYYY-MM-DD.`);
  }
  const date = dayStart(value);
  let round = "";
  try {
    round = dhaka.format(date);
  } catch {
    round = "";
  }
  if (round !== value) throw new ApiError(400, "INVALID_DATE", `${field} is not a calendar date.`);
  return date;
}

export function salesQuery(query: Record<string, unknown>): SalesQuery {
  const supported = ["q", "from", "to", "page", "pageSize"];
  if (Object.keys(query).some(key => !supported.includes(key))) {
    throw new ApiError(400, "INVALID_QUERY", "Only q, from, to, page and pageSize are supported.");
  }
  const text = query.q;
  if (text !== undefined && (typeof text !== "string" || text.trim().length > 100)) {
    throw new ApiError(400, "INVALID_QUERY", "Search text must be up to 100 characters.");
  }
  const from = query.from === undefined ? undefined : calendarDay(query.from, "from");
  const to = query.to === undefined ? undefined : calendarDay(query.to, "to");
  if (from && to && from.getTime() > to.getTime()) {
    throw new ApiError(400, "INVALID_RANGE", "The start date must not follow the end date.");
  }
  const result: SalesQuery = { q: (text as string | undefined)?.trim() ?? "" };
  if (from) result.from = from;
  if (to) result.to = dayEnd(to);
  return result;
}

// Match literal search text, including parentheses and plus signs.
export function literal(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Only this Seller's completed, paid lines count, before and after the unwind.
export function salesMatch(sellerId: ObjectId, range: Range): Document {
  const match: Document = { status: "Completed", "payment.status": "Paid", "items.sellerId": sellerId };
  if (range.from || range.to) {
    match.paidAt = { ...(range.from && { $gte: range.from }), ...(range.to && { $lte: range.to }) };
  }
  return match;
}

// Search the order reference and the purchased snapshot title.
function salesSearch(q: string): Document | null {
  if (!q) return null;
  const pattern = literal(q);
  return { $expr: { $or: [
    { $regexMatch: { input: { $toString: "$_id" }, regex: pattern, options: "i" } },
    { $regexMatch: { input: "$items.title", regex: pattern, options: "i" } },
  ] } };
}

export function salesPipeline(sellerId: ObjectId, range: Range, q: string, options: Options): Document[] {
  const { page, pageSize } = options;
  const search = salesSearch(q);
  return [
    { $match: salesMatch(sellerId, range) },
    { $unwind: "$items" },
    { $match: { "items.sellerId": sellerId } },
    ...(search ? [{ $match: search }] : []),
    { $facet: {
      rows: [
        // A product ID keeps tied dates on a single stable order.
        { $sort: { paidAt: -1, _id: -1, "items.productId": 1 } },
        { $skip: (page - 1) * pageSize },
        { $limit: pageSize },
        { $project: {
          _id: 0, orderId: { $toString: "$_id" }, paidAt: 1, title: "$items.title",
          quantity: "$items.quantity", gross: "$items.paidAmount",
          commission: "$items.commission", net: "$items.net",
        } },
      ],
      count: [{ $count: "total" }],
    } },
  ];
}

// Use the discounted amounts recorded at checkout, not current prices.
export function saleLine(row: Stored): SaleLine {
  return {
    orderId: row.orderId,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    title: row.title,
    quantity: row.quantity,
    gross: moneyToNumber(row.gross),
    commission: moneyToNumber(row.commission),
    net: moneyToNumber(row.net),
  };
}

export async function sellerSales(sellerId: ObjectId, query: SalesQuery, options: Options) {
  const { collections } = await getDatabase();
  const result = await collections.orders
    .aggregate<Facet>(salesPipeline(sellerId, query, query.q, options))
    .next();
  const rows = (result?.rows ?? []).map(saleLine);
  return paginated(rows, result?.count[0]?.total ?? 0, options);
}
