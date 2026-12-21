import assert from "node:assert/strict";
import { Long, ObjectId } from "mongodb";

export async function verifyBuyerActivity({ orders, reviews }, buyer, other, summary, request) {
  const empty = { purchaseCount: 0, totalSpent: 0, downloadableItems: 0, reviewCount: 0, purchases: [], downloads: [] };
  assert.deepEqual((await summary(buyer)).activity, empty);
  const money = Long.fromNumber;
  const now = new Date();
  const fixtures = Array.from({ length: 6 }, (_, index) => {
    const _id = new ObjectId();
    const paid = index < 5;
    const items = Array.from({ length: index === 0 ? 2 : 1 }, (_, line) => ({
      productId: new ObjectId(), sellerId: new ObjectId(), title: "Asset " + index + "-" + line,
      quantity: 1, privateKey: "hidden-key", fileVersion: 1, regular: money(1005), discount: money(0),
      paidAmount: money(1005), commission: money(101), net: money(904),
      ...(index < 4 && { lastAccessedAt: new Date(now.getTime() - 1000 * index - line) }),
    }));
    const total = money(1005 * items.length);
    return {
      _id, buyerId: buyer.id, buyerEmailSnapshot: buyer.credentials.email, items,
      currency: "BDT", total, subtotal: total, discount: money(0), createdAt: now, updatedAt: now,
      idempotencyKey: String(_id), requestFingerprint: String(_id), events: [],
      status: paid ? "Completed" : "Pending",
      ...(paid && { paidAt: new Date(now.getTime() - 10000 + 1000 * index) }),
      payment: {
        gateway: "Stripe", tranId: String(_id), status: paid ? "Paid" : "Pending",
        ...(paid && { checkoutSessionId: "cs_test_" + _id, paymentIntentId: "pi_" + _id,
          validatedAt: now, validatedAmount: total, validatedCurrency: "BDT", validationStatus: "succeeded" }),
      },
    };
  });
  const feedback = fixtures.slice(0, 2).map((order, index) => ({
    _id: new ObjectId(), orderId: order._id, buyerId: buyer.id, productId: order.items[0].productId,
    comment: "Helpful documentation.", rating: 5, createdAt: now, updatedAt: now,
    status: index ? "Deleted" : "Visible", ...(index && { deletedAt: now }),
  }));
  try {
    await orders.insertMany(fixtures);
    await reviews.insertMany(feedback);
    const { activity } = await summary(buyer);
    assert.equal(activity.purchaseCount, 5);
    assert.equal(activity.totalSpent, 6030);
    assert.equal(activity.downloadableItems, 6);
    assert.equal(activity.reviewCount, 1);
    assert.deepEqual(activity.purchases.map(row => row.title), ["Asset 4-0", "Asset 3-0", "Asset 2-0", "Asset 1-0"]);
    assert.deepEqual(activity.downloads.map(row => row.title), ["Asset 0-0", "Asset 0-1", "Asset 1-0", "Asset 2-0"]);
    assert.deepEqual(Object.keys(activity.downloads[0]).sort(), ["accessedAt", "orderId", "productId", "title"]);
    assert.deepEqual(Object.keys(activity.purchases[0]).sort(), ["itemCount", "orderId", "paidAt", "title", "total"]);
    assert.deepEqual((await summary(other)).activity, empty);
    const page = async (number, actor = buyer) =>
      (await request("/orders?pageSize=5&page=" + number, "GET", undefined, actor)).body;
    const first = await page(1);
    const second = await page(2);
    assert.deepEqual(first.meta, { page: 1, pageSize: 5, total: 6, totalPages: 2 });
    assert.equal(first.data.length, 5);
    assert.equal(first.data[0].paymentStatus, "Pending");
    assert.deepEqual([...first.data, ...second.data].map(row => row.orderId), fixtures.map(row => String(row._id)).reverse());
    assert.equal(second.data[0].items.length, 2);
    assert.deepEqual((await page(3)).data, []);
    assert.equal((await page(1, other)).meta.total, 0);
    const path = "/orders/" + fixtures[0]._id;
    await request(path, "GET", undefined, other, 404);
    const detail = (await request(path, "GET", undefined, buyer)).body.data;
    assert.deepEqual(detail.transaction, { reference: String(fixtures[0]._id), gateway: "Stripe", subtotal: 2010, discount: 0 });
    assert.doesNotMatch(JSON.stringify([first, detail]), /hidden-key|checkoutSessionId|paymentIntentId|buyerEmail|commission|sellerId|idempotencyKey/);
    for (const query of ["page=0", "pageSize=51", "buyerId=" + buyer.id]) {
      await request("/orders?" + query, "GET", undefined, other, 400);
    }
    console.log("Verified purchase pagination, stable dates, owner-only transactions and private fields.");
    console.log("Verified Buyer totals, private activity, paid-only counts and independent four-row histories.");
  } finally {
    await reviews.deleteMany({ buyerId: buyer.id, _id: { $in: feedback.map(item => item._id) } });
    await orders.deleteMany({ buyerId: buyer.id, _id: { $in: fixtures.map(item => item._id) } });
  }
}
