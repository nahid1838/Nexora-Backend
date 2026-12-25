import type { Long } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../database/client.js";
import type { Order, Payment } from "../../database/types.js";
import { moneyToNumber, objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";
import { validate } from "../users/users.schema.js";

const orderStatuses = ["Pending", "Completed", "Failed", "Cancelled", "On hold"] as const;
const paymentStatuses = ["Pending", "Paid", "Failed", "Cancelled", "Review"] as const;

// q must identify one order: a 24-character order ID or the buyer email on the order snapshot.
const orderListSchema = z.strictObject({
  q: z.string().trim().min(1).max(100)
    .refine(value => /^[a-f0-9]{24}$/i.test(value) || value.includes("@"), {
      message: "Enter an order ID or buyer email.",
    })
    .optional(),
  status: z.enum(orderStatuses).optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

const paymentListSchema = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(paymentStatuses).optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

type OrderRow = {
  id: string;
  buyerEmail: string;
  status: Order["status"];
  paymentStatus: Payment["status"];
  total: Long;
  createdAt: Date;
  paidAt: Date | null;
};

type PaymentRow = {
  orderId: string;
  tranId: string;
  gateway: string;
  status: Payment["status"];
  validationStatus: string | null;
  validatedAt: Date | null;
  total: Long;
  createdAt: Date;
};

type OrderFacet = { rows: OrderRow[]; count: { total: number }[] };
type PaymentFacet = { rows: PaymentRow[]; count: { total: number }[] };

const orderSummary = {
  _id: 0,
  id: { $toString: "$_id" },
  buyerEmail: "$buyerEmailSnapshot",
  status: 1,
  paymentStatus: "$payment.status",
  total: 1,
  createdAt: 1,
  paidAt: { $ifNull: ["$paidAt", null] },
};

const paymentSummary = {
  _id: 0,
  orderId: { $toString: "$_id" },
  tranId: "$payment.tranId",
  gateway: "$payment.gateway",
  status: "$payment.status",
  validationStatus: { $ifNull: ["$payment.validationStatus", null] },
  validatedAt: { $ifNull: ["$payment.validatedAt", null] },
  total: 1,
  createdAt: 1,
};

export function orderFilters(query: Record<string, unknown>) {
  const { q, status } = validate(orderListSchema, query);
  return {
    ...(status && { status }),
    // Order IDs resolve through the primary key. Buyer email is a literal, case-insensitive
    // snapshot search so an admin can paste or partly type the address they already see.
    ...(q && (/^[a-f0-9]{24}$/i.test(q)
      ? { _id: objectId(q) }
      : { buyerEmailSnapshot: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") })),
  };
}

export function paymentFilters(query: Record<string, unknown>) {
  const { q, status } = validate(paymentListSchema, query);
  return {
    ...(status && { "payment.status": status }),
    // Transaction IDs are unique and always copied whole, so the lookup stays an exact match.
    ...(q && { "payment.tranId": q }),
  };
}

export async function listOrders(query: Record<string, unknown>) {
  const { page, pageSize } = readPagination(query);
  const filter = orderFilters(query);
  const { collections } = await getDatabase();
  const result = await collections.orders.aggregate<OrderFacet>([
    { $match: filter },
    { $sort: { createdAt: -1, _id: -1 } },
    { $facet: {
      rows: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }, { $project: orderSummary }],
      count: [{ $count: "total" }],
    } },
  ]).next();
  const rows = (result?.rows ?? []).map(row => ({ ...row, total: moneyToNumber(row.total) }));
  return paginated(rows, result?.count[0]?.total ?? 0, { page, pageSize });
}

export async function listPayments(query: Record<string, unknown>) {
  const { page, pageSize } = readPagination(query);
  const filter = paymentFilters(query);
  const { collections } = await getDatabase();
  const result = await collections.orders.aggregate<PaymentFacet>([
    { $match: filter },
    { $sort: { createdAt: -1, _id: -1 } },
    { $facet: {
      rows: [{ $skip: (page - 1) * pageSize }, { $limit: pageSize }, { $project: paymentSummary }],
      count: [{ $count: "total" }],
    } },
  ]).next();
  const rows = (result?.rows ?? []).map(row => ({ ...row, total: moneyToNumber(row.total) }));
  return paginated(rows, result?.count[0]?.total ?? 0, { page, pageSize });
}

function readId(id: unknown) {
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) {
    throw new ApiError(400, "INVALID_ID", "Invalid order ID.");
  }
  return objectId(id);
}

// Checkout sessions, payment intents and webhook identifiers never reach the admin API.
function safePayment(payment: Payment) {
  return {
    gateway: payment.gateway,
    tranId: payment.tranId,
    status: payment.status,
    validationStatus: payment.validationStatus ?? null,
    validatedAt: payment.validatedAt ?? null,
    validatedAmount: payment.validatedAmount ? moneyToNumber(payment.validatedAmount) : null,
    validatedCurrency: payment.validatedCurrency ?? null,
    lastCheckedAt: payment.lastCheckedAt ?? null,
  };
}

export async function orderDetail(id: unknown) {
  const _id = readId(id);
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({ _id });
  if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  const buyer = await collections.users.findOne(
    { _id: order.buyerId }, { projection: { name: 1, email: 1, status: 1 } },
  );
  return {
    id: order._id.toHexString(),
    status: order.status,
    currency: order.currency,
    retryOf: order.retryOf?.toHexString() ?? null,
    buyer: {
      id: order.buyerId.toHexString(),
      email: order.buyerEmailSnapshot,
      name: buyer?.name ?? null,
      status: buyer?.status ?? null,
    },
    // Recorded amounts only: the server never recomputes price, discount or commission here.
    items: order.items.map(item => ({
      productId: item.productId.toHexString(),
      sellerId: item.sellerId.toHexString(),
      title: item.title,
      quantity: item.quantity,
      fileVersion: item.fileVersion,
      regular: moneyToNumber(item.regular),
      discount: moneyToNumber(item.discount),
      paidAmount: moneyToNumber(item.paidAmount),
      commission: moneyToNumber(item.commission),
      net: moneyToNumber(item.net),
      lastDownloadedAt: item.lastDownloadedAt ?? null,
      lastAccessedAt: item.lastAccessedAt ?? null,
    })),
    totals: {
      subtotal: moneyToNumber(order.subtotal),
      discount: moneyToNumber(order.discount),
      total: moneyToNumber(order.total),
    },
    payment: safePayment(order.payment),
    activity: order.events.map(event => ({
      at: event.at,
      type: event.type,
      source: event.source,
      reasonCode: event.reasonCode ?? null,
    })),
    createdAt: order.createdAt,
    paidAt: order.paidAt ?? null,
  };
}

// The payments detail is keyed by order ID, matching how payment records are stored.
export async function paymentDetail(id: unknown) {
  const _id = readId(id);
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({ _id });
  if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  return {
    orderId: order._id.toHexString(),
    orderStatus: order.status,
    buyerEmail: order.buyerEmailSnapshot,
    total: moneyToNumber(order.total),
    currency: order.currency,
    paidAt: order.paidAt ?? null,
    payment: safePayment(order.payment),
  };
}
