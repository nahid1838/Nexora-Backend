import assert from "node:assert/strict";
import { Long, ObjectId } from "mongodb";
import { settleOrder } from "../src/modules/checkout/settlement.ts";

const money = Long.fromNumber;
const key = () => new ObjectId().toHexString();

// Synthetic Stripe reads and isolated test products. Never use real payment data.
export async function verifySettlement({ users, products, orders }, snapshot, product, secondSeller) {
  const buyer = { _id: snapshot.buyerId };
  const original = await users.findOne(buyer);
  const first = { ...product, _id: new ObjectId(), totalSales: 0 };
  const second = { ...first, _id: new ObjectId(), sellerId: secondSeller };
  const ids = [first._id, second._id];
  const keep = product._id;
  const created = [];
  const items = [first, second].map(({ _id, sellerId }, index) => ({
    ...snapshot.items[0], productId: _id, sellerId, regular: money(1100),
    discount: money(index ? 95 : 100), paidAmount: money(index ? 1005 : 1000),
    commission: money(index ? 101 : 100), net: money(index ? 904 : 900),
  }));
  const attempt = async () => {
    const _id = new ObjectId();
    const orderId = _id.toHexString();
    const sessionId = "cs_test_" + key();
    created.push(_id);
    await orders.insertOne({
      ...snapshot, _id, items, idempotencyKey: key(), subtotal: money(2200), discount: money(195), total: money(2005),
      payment: { ...snapshot.payment, tranId: key(), checkoutSessionId: sessionId, validationStatus: "awaiting_settlement" },
    });
    const checkout = {
      id: sessionId, metadata: { orderId }, client_reference_id: orderId, mode: "payment", status: "complete",
      payment_status: "paid", amount_total: 2005, livemode: false, currency: "bdt",
      payment_intent: { id: "pi_" + key(), status: "succeeded", metadata: { orderId }, amount: 2005,
        amount_received: 2005, livemode: false, currency: "bdt" },
    };
    return { _id, checkout };
  };
  try {
    await products.insertMany([first, second]);
    await users.updateOne(buyer, { $set: { cartProductIds: [...ids, keep] } });
    const blocked = await attempt();
    await users.updateOne(buyer, { $set: { status: "Blocked" } });
    await settleOrder(blocked._id, blocked.checkout);
    const held = await orders.findOne({ _id: blocked._id });
    assert.equal(held.status, "On hold");
    assert.equal(held.paidAt, undefined);
    assert.equal(await products.countDocuments({ _id: { $in: ids }, totalSales: 0 }), 2);
    assert.deepEqual((await users.findOne(buyer)).cartProductIds, [...ids, keep]);
    await users.updateOne(buyer, { $set: { status: "Active" } });
    await orders.deleteOne({ _id: blocked._id });

    const { _id, checkout } = await attempt();
    const eventId = "evt_" + key();
    await Promise.all([settleOrder(_id, checkout, eventId), settleOrder(_id, checkout, eventId), settleOrder(_id, checkout)]);
    await settleOrder(_id, checkout, eventId);
    const paid = await orders.findOne({ _id });
    assert.equal(paid.status, "Completed");
    assert.equal(paid.payment.status, "Paid");
    assert.equal(paid.payment.paymentIntentId, checkout.payment_intent.id);
    assert.equal(paid.payment.validatedAmount.toNumber(), 2005);
    assert.equal(paid.events.filter(e => e.type === "PaymentSettled").length, 1);
    assert.deepEqual(paid.items.map(line => [line.net.toNumber(), line.commission.toNumber()]), [[900, 100], [904, 101]]);
    assert.deepEqual((await users.findOne(buyer)).cartProductIds, [keep]);

    const conflict = await attempt();
    await settleOrder(conflict._id, conflict.checkout);
    assert.equal((await orders.findOne({ _id: conflict._id })).payment.status, "Review");
    assert.equal(await products.countDocuments({ _id: { $in: ids }, totalSales: 1 }), 2);
    assert.deepEqual(await orders.findOne({ _id }), paid);
    console.log("Verified settlement rollback, concurrent replay, mixed sellers, cart retention and duplicate license review.");
  } finally {
    await orders.deleteMany({ _id: { $in: created } });
    await products.deleteMany({ _id: { $in: ids } });
    await users.updateOne(buyer, { $set: { status: original.status, cartProductIds: original.cartProductIds } });
  }
}
