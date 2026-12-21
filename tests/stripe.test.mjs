import assert from "node:assert/strict";
import test from "node:test";
import { Long, ObjectId } from "mongodb";
import { hostedSession, sessionParams, startCheckout } from "../src/modules/checkout/stripe.ts";

const order = {
  _id: new ObjectId(), status: "Pending", createdAt: new Date(), total: Long.fromNumber(8500),
  payment: { gateway: "Stripe", tranId: "attempt", status: "Pending" },
  items: [{ productId: new ObjectId(), paidAmount: Long.fromNumber(8500), title: "Kit", privateKey: "hidden" }],
};
const id = order._id.toHexString();
const session = {
  id: "cs_test_example", mode: "payment", livemode: false, currency: "bdt", amount_total: 8500,
  client_reference_id: id, metadata: { orderId: id }, status: "open", payment_status: "unpaid",
  url: "https://checkout.stripe.com/c/pay/test",
};
const provider = sessions => ({ checkout: { sessions } });

test("both Stripe returns start at the verification page for new attempts", () => {
  const params = sessionParams({ ...order, idempotencyKey: "v2:attempt" }, true);
  assert.equal(params.cancel_url, params.success_url);
  assert.ok(params.success_url.endsWith("/payment/pending?order=" + id));
});

test("lost response reuses the same Stripe key and immutable amounts", async () => {
  let calls = 0;
  const stripe = provider({ create(params, options) {
    assert.equal(options.idempotencyKey, "nexora-attempt");
    assert.equal(params.line_items[0].price_data.unit_amount, 8500);
    assert.ok(!JSON.stringify(params).includes("hidden"));
    assert.ok(params.cancel_url.endsWith("/purchase/buy/" + order.items[0].productId));
    if (!calls++) throw new Error("timeout");
    return session;
  } });
  await assert.rejects(hostedSession(stripe, order, false), /timeout/);
  assert.equal((await hostedSession(stripe, order, false)).url, session.url);
});

test("saved sessions are retrieved and validated before redirect", async () => {
  const saved = { ...order, payment: { ...order.payment, checkoutSessionId: session.id } };
  for (const change of [{ livemode: true }, { amount_total: 1 }, { currency: "usd" }, { metadata: {} },
    { url: "https://checkout.stripe.com.example.org/" }, { id: "other" }, { payment_status: "paid" },
    { status: "expired" }]) {
    const stripe = provider({ retrieve: () => ({ ...session, ...change }) });
    await assert.rejects(hostedSession(stripe, saved, true), { name: "Error" });
  }
});

test("do not create sessions for stale attempts or live keys", async () => {
  await assert.rejects(hostedSession({}, { ...order, createdAt: new Date(0) }, true), { code: "REVIEW_REQUIRED" });
  process.env.STRIPE_SECRET_KEY = "sk_live_invalid";
  await assert.rejects(startCheckout({}, {}), { code: "STRIPE_UNAVAILABLE" });
});
