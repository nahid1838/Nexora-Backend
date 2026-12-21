import type { RequestHandler } from "express";
import type { ObjectId } from "mongodb";
import Stripe from "stripe";
import { getDatabase } from "../../database/client.js";
import type { Order } from "../../database/types.js";
import { moneyToNumber, objectId } from "../../database/values.js";
import { ApiError } from "../../shared/errors/ApiError.js";
import { testStripe } from "./stripe.js";

const supported = new Set([
  "checkout.session.completed", "checkout.session.expired",
  "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
]);

function retryLater() {
  return new ApiError(503, "PAYMENT_UNCONFIRMED", "Payment verification is unavailable. Try again later.");
}

export function verifyEvent(body: unknown, signature?: string) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret?.startsWith("whsec_") || secret.length <= 6) throw retryLater();
  if (!Buffer.isBuffer(body) || !signature) {
    throw new ApiError(400, "INVALID_SIGNATURE", "Signed JSON required.");
  }
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    throw new ApiError(400, "INVALID_SIGNATURE", "Invalid Stripe signature.");
  }
  if (event.livemode !== false || !/^evt_[a-zA-Z0-9]+$/.test(event.id)) {
    throw new ApiError(400, "INVALID_EVENT", "Expected a test event.");
  }
  return event;
}

// Only a current Stripe read can close a checkout. Paid evidence awaits Step 13.08.
export function classifySession(order: Order, session: Stripe.Checkout.Session, eventType?: string) {
  const id = order._id.toHexString();
  const amount = moneyToNumber(order.total);
  if (session.livemode !== false || session.mode !== "payment" || session.currency !== "bdt"
    || session.amount_total !== amount || session.client_reference_id !== id
    || session.metadata?.orderId !== id || order.payment.gateway !== "Stripe"
    || (order.payment.checkoutSessionId && session.id !== order.payment.checkoutSessionId)) {
    throw retryLater();
  }
  const intent = session.payment_intent;
  if (typeof intent === "string" || (intent && (intent.livemode !== false || intent.currency !== "bdt"
    || intent.amount !== amount || intent.metadata.orderId !== id))
    || (order.payment.paymentIntentId && order.payment.paymentIntentId !== intent?.id)) {
    throw retryLater();
  }
  if (session.payment_status === "paid" && session.status === "complete") return "awaiting_settlement";
  if (session.payment_status !== "unpaid" || intent?.amount_received) throw retryLater();
  if (session.status === "expired" && (!intent || intent.status === "canceled")) return "expired";
  if (session.status === "open") return "open";
  if (session.status !== "complete" || eventType === "checkout.session.async_payment_succeeded") throw retryLater();
  if (eventType === "checkout.session.async_payment_failed") {
    if (intent?.status === "requires_payment_method" || intent?.status === "canceled") return "failed";
    throw retryLater();
  }
  return "processing";
}

async function reconcile(order: Order, sessionId: string, event?: Stripe.Event) {
  if (order.status !== "Pending" || order.payment.gateway !== "Stripe"
    || order.payment.status !== "Pending" || (event && order.payment.processedEventIds?.includes(event.id))) return;
  const stripe = testStripe();
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ["payment_intent"],
  }).catch(() => { throw retryLater(); });
  if (session.id !== sessionId || (event && session.status === "open")) throw retryLater();
  const result = classifySession(order, session, event?.type);
  const terminal = result === "expired" ? "Cancelled" : result === "failed" ? "Failed" : undefined;
  const now = new Date();
  const { collections } = await getDatabase();
  // Commit evidence and event receipt together. A late read must never undo paid evidence.
  const saved = await collections.orders.updateOne({
    _id: order._id, status: "Pending", "payment.gateway": "Stripe", "payment.status": "Pending",
    $or: [{ "payment.checkoutSessionId": sessionId }, { "payment.checkoutSessionId": { $exists: false } }],
    ...(event && { "payment.processedEventIds": { $ne: event.id } }),
    ...(result !== "awaiting_settlement" && { "payment.validationStatus": { $ne: "awaiting_settlement" } }),
  }, {
    $set: {
      "payment.checkoutSessionId": sessionId, "payment.lastCheckedAt": now,
      "payment.validationStatus": result, updatedAt: now,
      ...(terminal && { status: terminal, "payment.status": terminal }),
    },
    ...(event && { $addToSet: { "payment.processedEventIds": event.id } }),
  });
  if (!saved.matchedCount) {
    const current = await collections.orders.findOne({ _id: order._id });
    if (!current || current.payment.gateway !== "Stripe" || current.payment.checkoutSessionId !== sessionId) {
      throw retryLater();
    }
  }
}

export async function reconcileReturn(buyerId: ObjectId, orderId: ObjectId) {
  const { collections } = await getDatabase();
  const order = await collections.orders.findOne({ _id: orderId, buyerId, "payment.gateway": "Stripe" });
  if (!order || order.payment.gateway !== "Stripe") throw new ApiError(404, "NOT_FOUND", "Order not found.");
  if (!order.payment.checkoutSessionId) throw retryLater();
  await reconcile(order, order.payment.checkoutSessionId);
}

export const stripeWebhook: RequestHandler = async (request, response) => {
  const event = verifyEvent(request.body, request.get("stripe-signature"));
  if (supported.has(event.type)) {
    const session = event.data.object;
    if (session.object !== "checkout.session" || session.livemode !== false || !/^cs_test_[a-zA-Z0-9]+$/.test(session.id)) {
      throw new ApiError(400, "INVALID_SESSION", "Expected a test Checkout Session.");
    }
    const { collections } = await getDatabase();
    let order = await collections.orders.findOne({ "payment.checkoutSessionId": session.id });
    // A webhook can arrive before the create response is persisted. Metadata only locates
    // a candidate. Reconcile checks the retrieved session against the order before linking.
    const id = session.metadata?.orderId;
    if (!order && id && /^[a-f0-9]{24}$/.test(id) && session.client_reference_id === id) {
      order = await collections.orders.findOne({
        _id: objectId(id), "payment.gateway": "Stripe", "payment.checkoutSessionId": { $exists: false },
      });
    }
    if (order) await reconcile(order, session.id, event);
  }
  response.status(204).end();
};
