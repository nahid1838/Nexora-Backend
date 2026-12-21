import type { RequestHandler } from "express";
import { getDatabase } from "../../database/client.js";
import type { Order } from "../../database/types.js";
import { moneyToNumber, objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { paginated, readPagination } from "../../shared/pagination.js";

const summaryFields = {
  createdAt: 1, status: 1, "payment.status": 1, paidAt: 1, total: 1,
  "items.title": 1, "items.paidAmount": 1, "items.productId": 1,
};

// Use purchased snapshots even when a listing has changed or disappeared.
function summary(order: Order) {
  return {
    orderId: order._id.toHexString(), createdAt: order.createdAt, status: order.status,
    paymentStatus: order.payment.status, paidAt: order.paidAt ?? null, total: moneyToNumber(order.total),
    items: order.items.map(item => ({
      productId: item.productId.toHexString(), title: item.title, amount: moneyToNumber(item.paidAmount),
    })),
  };
}

export const listPurchases: RequestHandler = async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  if (Object.keys(request.query).some(key => key !== "page" && key !== "pageSize")) {
    throw new ApiError(400, "INVALID_QUERY", "Only page and pageSize are supported.");
  }
  const options = readPagination(request.query);
  const { page, pageSize } = options;
  const { collections } = await getDatabase();
  const filter = { buyerId: response.locals.identity.userId };
  const [rows, total] = await Promise.all([
    collections.orders.find(filter, { projection: summaryFields })
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).toArray(),
    collections.orders.countDocuments(filter),
  ]);
  response.json(paginated(rows.map(summary), total, options));
};

export const purchaseDetails: RequestHandler = async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const missing = new ApiError(404, "NOT_FOUND", "Order not found.");
  const id = request.params.id;
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) throw missing;
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({
    _id: objectId(id), buyerId: response.locals.identity.userId,
  }, { projection: {
    ...summaryFields, subtotal: 1, discount: 1, "payment.gateway": 1,
    "payment.tranId": 1, "payment.validationStatus": 1,
  } });
  if (!order) throw missing;
  response.json({ data: {
    ...summary(order),
    canResume: order.status === "Pending" && order.payment.validationStatus === "open",
    transaction: {
      reference: order.payment.tranId, gateway: order.payment.gateway,
      subtotal: moneyToNumber(order.subtotal), discount: moneyToNumber(order.discount),
    },
  } });
};
