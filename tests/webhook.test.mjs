import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { Long, ObjectId } from "mongodb";
import Stripe from "stripe";
import { app } from "../src/app.ts";
import { classifySession, verifyEvent } from "../src/modules/checkout/webhook.ts";
import { verifiedIntent } from "../src/modules/checkout/settlement.ts";

const secret = "whsec_" + randomBytes(32).toString("hex");
const sign = (payload, timestamp) => Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });

test("signed webhook uses raw bytes and rejects altered, expired, live or missing signatures", async t => {
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const post = async (body, signature) => {
    const result = await fetch("http://127.0.0.1:" + server.address().port + "/api/payments/webhook", {
      method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": signature },
    });
    return result.status;
  };
  const payload = JSON.stringify({ id: "evt_example", type: "unrelated", livemode: false }, null, 2);
  assert.equal(await post(payload, sign(payload)), 204);
  assert.equal(await post(payload + " ", sign(payload)), 400);
  assert.equal(await post(payload, ""), 400);
  assert.equal(await post(payload, sign(payload, Math.floor(Date.now() / 1000) - 600)), 400);
  const live = payload.replace("false", "true");
  assert.equal(await post(live, sign(live)), 400);
  assert.equal(await post("x".repeat(270000), "invalid"), 413);
  delete process.env.STRIPE_WEBHOOK_SECRET;
  assert.throws(() => verifyEvent(Buffer.from(payload), sign(payload)), { status: 503 });
});

const order = {
  _id: new ObjectId(), currency: "BDT", total: Long.fromNumber(8500),
  payment: { gateway: "Stripe", checkoutSessionId: "cs_test_example" },
};
const id = order._id.toHexString();
const session = {
  id: order.payment.checkoutSessionId, mode: "payment", livemode: false, amount_total: 8500,
  metadata: { orderId: id }, client_reference_id: id, currency: "bdt",
  status: "complete", payment_status: "unpaid", payment_intent: {
    livemode: false, currency: "bdt", amount: 8500, metadata: { orderId: id },
    status: "requires_payment_method", amount_received: 0,
  },
};
const failed = "checkout.session.async_payment_failed";
test("only confirmed terminal evidence releases the pending attempt", () => {
  assert.equal(classifySession(order, session), "processing");
  assert.equal(classifySession(order, session, failed), "failed");
  assert.equal(classifySession(order, { ...session, status: "open" }), "open");
  assert.equal(classifySession(order, { ...session, status: "expired", payment_intent: null }), "expired");
  const processing = { ...session, payment_intent: { ...session.payment_intent, status: "processing" } };
  assert.throws(() => classifySession(order, processing, failed), { status: 503 });
  assert.throws(() => classifySession(order, session, "checkout.session.async_payment_succeeded"), { status: 503 });
});

test("a stale failure event cannot override current paid evidence", () => {
  const paid = { ...session, payment_status: "paid" };
  assert.equal(classifySession(order, paid, failed), "awaiting_settlement");
  for (const change of [{ id: "cs_test_other" }, { amount_total: 20 }, { currency: "usd" },
    { livemode: true }, { metadata: {} }]) {
    assert.throws(() => classifySession(order, { ...paid, ...change }), { status: 503 });
  }
});

test("settlement requires the exact expanded, succeeded BDT intent for this order", () => {
  const intent = { ...session.payment_intent, status: "succeeded", amount_received: 8500, id: "pi_test" };
  const paid = { ...session, payment_status: "paid", payment_intent: intent };
  assert.equal(verifiedIntent(order, paid), intent.id);
  for (const change of [{ status: "open" }, { currency: "usd" }, { payment_status: "unpaid" },
    { amount_total: 8501 }, { id: "cs_test_different" }, { client_reference_id: "other" }, { livemode: true }]) {
    assert.throws(() => verifiedIntent(order, { ...paid, ...change }), /SESSION_MISMATCH/);
  }
  for (const change of [{ amount_received: 8499 }, { amount: 8600 }, { currency: "usd" },
    { metadata: {} }, { status: "requires_capture" }, { livemode: true }, { id: "wrong" }]) {
    assert.throws(() => verifiedIntent(order, { ...paid, payment_intent: { ...intent, ...change } }), /INTENT_MISMATCH/);
  }
  assert.throws(() => verifiedIntent({ ...order, payment: { ...order.payment, paymentIntentId: "pi_other" } }, paid));
  assert.throws(() => verifiedIntent(order, { ...paid, payment_intent: intent.id }), { status: 503 });
});
