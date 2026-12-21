import { Router } from "express";
import { z } from "zod";
import { moneyToNumber, objectId } from "../../database/values.js";
import { getDatabase } from "../../database/client.js";
import { verifyBuyer } from "../../middleware/requireRole.js";
import { verifyToken } from "../../middleware/verifyToken.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { cartItems, readCart } from "../cart/cart.service.js";
import { quoteItems } from "./quote.js";
import { hostedSession, startCheckout, testStripe } from "./stripe.js";
import { reconcileReturn } from "./webhook.js";
import { downloadOrderItem } from "./download.js";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/).optional();
const selection = z.union([
  z.strictObject({ fromCart: z.literal(true), fingerprint }),
  z.strictObject({
    productIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).min(1).max(200)
      .refine(ids => new Set(ids).size === ids.length),
    fingerprint,
  }),
]);

export const checkoutRoutes = Router();
export const paymentRoutes = Router();
export const orderRoutes = Router();

orderRoutes.get("/:id/downloads/:productId", verifyToken, verifyBuyer, downloadOrderItem);

orderRoutes.get("/:id", verifyToken, verifyBuyer, async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const missing = new ApiError(404, "NOT_FOUND", "Order not found.");
  const id = request.params.id;
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) throw missing;
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({
    _id: objectId(id), buyerId: response.locals.identity.userId,
  }, { projection: {
    status: 1, "payment.status": 1, "payment.validationStatus": 1, paidAt: 1, total: 1,
    "items.title": 1, "items.paidAmount": 1, "items.productId": 1,
  } });
  if (!order) throw missing;
  // Explicit allowlist keeps provider data, file keys and seller accounting private.
  response.json({ data: {
    orderId: id, status: order.status, paymentStatus: order.payment.status,
    canResume: order.status === "Pending" && order.payment.validationStatus === "open",
    paidAt: order.paidAt ?? null, total: moneyToNumber(order.total),
    items: order.items.map(item => ({
      productId: item.productId.toHexString(), title: item.title, amount: moneyToNumber(item.paidAmount),
    })),
  } });
});

// Retrieve the original open Session only. Never create a new order from a return page.
orderRoutes.post("/:id/resume", verifyToken, verifyBuyer, async (request, response) => {
  const id = request.params.id;
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({
    _id: objectId(id), buyerId: response.locals.identity.userId, status: "Pending",
    "payment.validationStatus": "open",
  });
  if (!order || order.payment.gateway !== "Stripe" || !order.payment.checkoutSessionId) {
    throw new ApiError(404, "NOT_FOUND", "No open checkout found.");
  }
  const { url } = await hostedSession(testStripe(), order, false);
  response.set("Cache-Control", "no-store").json({ data: { url } });
});

paymentRoutes.post("/reconcile", verifyToken, verifyBuyer, async (request, response) => {
  const input = z.strictObject({ orderId: z.string().regex(/^[a-f0-9]{24}$/) }).safeParse(request.body);
  if (!input.success) throw new ApiError(422, "INVALID_ORDER", "Supply an order ID.");
  await reconcileReturn(response.locals.identity.userId, objectId(input.data.orderId));
  response.status(204).end();
});

paymentRoutes.post("/init", verifyToken, verifyBuyer, async (request, response) => {
  const data = await startCheckout(response.locals.identity, request.body);
  response.set("Cache-Control", "no-store").json({ data });
});

checkoutRoutes.post("/quote", verifyToken, verifyBuyer, async (request, response) => {
  const input = selection.safeParse(request.body);
  if (!input.success) throw new ApiError(422, "INVALID_SELECTION", "Choose a cart or distinct product IDs.");
  const buyerId = response.locals.identity.userId;
  const items = "fromCart" in input.data
    ? await readCart(buyerId)
    : await cartItems(buyerId, input.data.productIds.map(objectId));
  const data = quoteItems(buyerId.toHexString(), items, input.data.fingerprint);
  response.json({ data });
});
