import { MongoServerError, type ObjectId } from "mongodb";
import type Stripe from "stripe";
import { getDatabase } from "../../database/client.js";
import { inTransaction } from "../../database/transactions.js";
import type { Order } from "../../database/types.js";
import { moneyToNumber } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";

type Session = Stripe.Checkout.Session;
class Conflict extends Error {}

export function matchesSession(order: Order, checkout: Session) {
  const id = order._id.toHexString();
  return order.payment.gateway === "Stripe" && checkout.livemode === false
    && /^cs_test_[a-zA-Z0-9]+$/.test(checkout.id)
    && (!order.payment.checkoutSessionId || order.payment.checkoutSessionId === checkout.id)
    && checkout.client_reference_id === id && checkout.metadata?.orderId === id
    && checkout.mode === "payment" && checkout.currency === "bdt" && order.currency === "BDT"
    && checkout.amount_total === moneyToNumber(order.total);
}

export function verifiedIntent(order: Order, checkout: Session) {
  if (!matchesSession(order, checkout) || order.payment.gateway !== "Stripe"
    || checkout.status !== "complete" || checkout.payment_status !== "paid") {
    throw new Conflict("SESSION_MISMATCH");
  }
  const intent = checkout.payment_intent;
  // A partial provider response must be retried, never treated as proof of payment.
  if (!intent || typeof intent === "string" || intent.status === "processing") {
    throw new ApiError(503, "INTENT_UNAVAILABLE", "Payment verification is pending.");
  }
  if (!/^pi_[a-zA-Z0-9]+$/.test(intent.id) || intent.livemode !== false
    || intent.status !== "succeeded" || intent.metadata?.orderId !== order._id.toHexString()
    || intent.currency !== "bdt" || intent.amount !== checkout.amount_total
    || intent.amount_received !== checkout.amount_total
    || (order.payment.paymentIntentId && order.payment.paymentIntentId !== intent.id)) {
    throw new Conflict("INTENT_MISMATCH");
  }
  return intent.id;
}

export async function holdOrder(orderId: ObjectId, reasonCode: string) {
  const { collections } = await getDatabase();
  const now = new Date();
  await collections.orders.updateOne({
    _id: orderId, "payment.gateway": "Stripe", status: { $in: ["Pending", "Cancelled", "Failed"] },
  }, {
    $set: { status: "On hold", "payment.status": "Review", "payment.lastCheckedAt": now,
      "payment.validationStatus": "review", updatedAt: now },
    $push: { events: { at: now, type: "PaymentReview", source: "stripe", reasonCode } },
  });
}

// Only pass a Checkout Session retrieved by our server, never the webhook or browser body.
export async function settleOrder(orderId: ObjectId, checkout: Session, eventId?: string) {
  const { client, collections } = await getDatabase();
  const { orders, products, users } = collections;
  try {
    await inTransaction(client, async session => {
      const order = await orders.findOne({ _id: orderId }, { session });
      if (!order || order.payment.gateway !== "Stripe") throw new Error("Missing Stripe order");
      if (order.status === "Completed" || order.status === "On hold") return;
      if (order.status !== "Pending" || order.payment.status !== "Pending") throw new Conflict("LATE_PAYMENT");
      const intentId = verifiedIntent(order, checkout);
      const now = new Date();
      const productIds = order.items.map(item => item.productId);
      const receipts = order.payment.processedEventIds ?? [];
      const processedEventIds = eventId && !receipts.includes(eventId) ? [...receipts, eventId] : receipts;
      // The immutable, schema-validated line commissions and seller nets now count as revenue.
      const result = await orders.updateOne({
        _id: orderId, status: "Pending", "payment.status": "Pending",
      }, {
        $set: {
          status: "Completed", paidAt: now, updatedAt: now, "payment.status": "Paid",
          "payment.checkoutSessionId": checkout.id, "payment.paymentIntentId": intentId,
          "payment.validatedAt": now, "payment.lastCheckedAt": now, "payment.validationStatus": "succeeded",
          "payment.validatedAmount": order.total, "payment.validatedCurrency": order.currency,
          "payment.processedEventIds": processedEventIds.slice(-100),
        },
        $push: { events: { at: now, type: "PaymentSettled", source: "stripe" } },
      }, { session });
      if (result.modifiedCount !== 1) throw new Error("Settlement write failed");

      const sales = await products.updateMany({
        $or: order.items.map(item => ({ _id: item.productId, sellerId: item.sellerId })),
      }, { $inc: { totalSales: 1 } }, { session });
      if (sales.modifiedCount !== productIds.length) throw new Conflict("PRODUCT_MISMATCH");

      const buyer = await users.updateOne({ _id: order.buyerId, role: "Buyer", status: "Active" }, {
        $pullAll: { cartProductIds: productIds }, $inc: { checkoutRevision: 1 },
      }, { session });
      if (!buyer.matchedCount) throw new Conflict("BUYER_UNAVAILABLE");
    });
  } catch (error) {
    // Only flag the conflicting attempt after all writes have rolled back.
    if (error instanceof Conflict) return holdOrder(orderId, error.message);
    if (error instanceof MongoServerError && error.code === 11000) return holdOrder(orderId, "DUPLICATE_PAYMENT_OR_LICENSE");
    throw error;
  }
}
