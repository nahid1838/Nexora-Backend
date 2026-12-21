import Stripe from "stripe";
import { env } from "../../config/env.js";
import { getDatabase } from "../../database/client.js";
import type { Order } from "../../database/types.js";
import { moneyToNumber, objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import type { Identity } from "../users/users.service.js";
import { preparePendingOrder } from "./pending-order.js";

function unavailable() {
  return new ApiError(503, "STRIPE_UNAVAILABLE", "Stripe checkout is unavailable. Retry this checkout later.");
}

export function sessionParams(order: Order, fromCart: boolean) {
  const id = order._id.toHexString();
  // Stripe requires identical parameters when retrying a pre-13.09 attempt.
  const result = order.idempotencyKey?.startsWith("v2:") ? env.siteOrigin + "/payment/pending?order=" + id : null;
  const [first] = order.items;
  const path = !fromCart && first && order.items.length === 1
    ? "/purchase/buy/" + first.productId.toHexString() : "/checkout";
  return {
    mode: "payment" as const,
    client_reference_id: id,
    metadata: { orderId: id },
    payment_intent_data: { metadata: { orderId: id } },
    customer_email: order.buyerEmailSnapshot,
    success_url: result ?? env.siteOrigin + path + "?stripe=return&order=" + id,
    cancel_url: result ?? env.siteOrigin + path,
    line_items: order.items.map(item => ({
      quantity: 1,
      price_data: {
        currency: "bdt", unit_amount: moneyToNumber(item.paidAmount),
        product_data: { name: item.title },
      },
    })),
  };
}

export async function hostedSession(stripe: Stripe, order: Order, fromCart: boolean) {
  const payment = order.payment;
  if (payment.gateway !== "Stripe" || order.status !== "Pending" || payment.status !== "Pending") {
    throw new ApiError(409, "ORDER_CLOSED", "This order cannot accept another payment.");
  }
  // A lost create response can safely be replayed only within Stripe's retention window.
  if (!payment.checkoutSessionId && Date.now() - order.createdAt.getTime() >= 23 * 3600000) {
    throw new ApiError(409, "REVIEW_REQUIRED", "This checkout needs verification before another attempt.");
  }
  const session = payment.checkoutSessionId
    ? await stripe.checkout.sessions.retrieve(payment.checkoutSessionId)
    : await stripe.checkout.sessions.create(sessionParams(order, fromCart), {
      idempotencyKey: "nexora-" + payment.tranId,
    });
  const id = order._id.toHexString();
  if (session.livemode !== false || session.mode !== "payment" || session.currency !== "bdt"
    || session.amount_total !== moneyToNumber(order.total) || session.client_reference_id !== id
    || session.metadata?.orderId !== id || (payment.checkoutSessionId && session.id !== payment.checkoutSessionId)) {
    throw unavailable();
  }
  if (session.status !== "open" || session.payment_status !== "unpaid") {
    throw new ApiError(409, "SESSION_CLOSED", "Stripe checkout has closed. Awaiting payment verification.");
  }
  if (!session.url?.startsWith("https://checkout.stripe.com/")) throw unavailable();
  return { id: session.id, url: session.url };
}

export function testStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key?.startsWith("sk_test_") || (env.nodeEnv === "production" && !env.siteOrigin.startsWith("https://"))) {
    throw unavailable();
  }
  return new Stripe(key, { timeout: 8000, maxNetworkRetries: 1 });
}

export async function startCheckout(actor: Identity, input: unknown) {
  const stripe = testStripe();
  const attempt = await preparePendingOrder(actor, input);
  if (attempt.status !== "Pending") return attempt;
  const { collections: { orders } } = await getDatabase();
  const filter = {
    _id: objectId(attempt.orderId), buyerId: actor.userId,
    status: "Pending" as const, "payment.gateway": "Stripe", "payment.status": "Pending",
  };
  const order = await orders.findOne(filter);
  if (!order) throw new ApiError(409, "ORDER_CHANGED", "Order status changed. Please check again.");

  let session;
  try {
    session = await hostedSession(stripe, order, !!input && typeof input === "object" && "fromCart" in input);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // A definitive amount rejection created no Session. A timeout is never proof of failure.
    if (error instanceof Stripe.errors.StripeInvalidRequestError && error.code === "amount_too_small") {
      await orders.updateOne({ ...filter, "payment.checkoutSessionId": { $exists: false } }, {
        $set: { status: "Failed", "payment.status": "Failed", updatedAt: new Date() },
      });
      throw new ApiError(422, "BELOW_MINIMUM", "Below Stripe’s minimum payment. Add more products to your cart.");
    }
    throw unavailable();
  }
  const saved = await orders.updateOne({
    ...filter, $or: [{ "payment.checkoutSessionId": { $exists: false } }, { "payment.checkoutSessionId": session.id }],
  }, { $set: { "payment.checkoutSessionId": session.id, updatedAt: new Date() } });
  if (!saved.matchedCount) throw new ApiError(409, "ORDER_CHANGED", "Order status changed. Please check again.");
  return { ...attempt, url: session.url };
}
