// Explicit development-only integration check. Never loaded by npm test.
import assert from "node:assert/strict";
import { Long, ObjectId } from "mongodb";
import { closeDatabase, getDatabase } from "../src/database/client.ts";
import { runCommand } from "../src/database/command.ts";
import { catalog, names, prepareCollections, seedCategories } from "../src/database/setup.ts";
import { inTransaction } from "../src/database/transactions.ts";
import { poisha } from "../src/database/values.ts";
import { categoryPipeline } from "../src/modules/categories/categories.routes.ts";

const now = new Date();
const token = new ObjectId().toHexString();
const generated = new Map(names.map(name => [name, []]));
function record(name) {
  const _id = new ObjectId();
  generated.get(name).push(_id);
  return { _id, createdAt: now, updatedAt: now };
}
const duplicate = { code: 11000 };
const invalid = { code: 121 };
const users = ["Buyer", "Seller", "Admin"].map(role => ({
  ...record("users"), name: "Test " + role, role, status: "Active",
  email: role.toLowerCase() + token + "@example.invalid", emailVerified: false,
  ...(role === "Seller" && { store: { name: "Fixture", description: "Temporary" } }),
}));
const [buyer, seller, admin] = users;
const category = {
  ...record("categories"), slug: "check-" + token, name: "Test", active: true, displayOrder: 999,
};
const product = {
  ...record("products"), categoryId: category._id, sellerId: seller._id, title: "Fixture",
  shortDescription: "Test", description: "Temporary", thumbnail: "https://example.invalid/image",
  previews: ["https://example.invalid/image"], tags: ["fixture"], searchTerms: ["fixture"],
  file: { key: token, bytes: 100, version: 1, type: "zip" },
  regular: poisha(1005), effectivePrice: poisha(1005), revision: 1, totalSales: 0, ratingCount: 0,
  status: "Approved", reviewedBy: admin._id, reviewedAt: now, publishedAt: now,
};

async function checkTransactions(client, c) {
  const abort = new Error("forced rollback");
  async function write(session) {
    await c.users.insertOne(buyer, { session });
    await c.categories.insertOne(category, { session });
  }
  await assert.rejects(inTransaction(client, async session => {
    await write(session);
    throw abort;
  }), error => error === abort);
  assert.equal(await c.users.findOne({ _id: buyer._id }), null);
  assert.equal(await c.categories.findOne({ _id: category._id }), null);
  await inTransaction(client, write);
  assert.ok(await c.users.findOne({ _id: buyer._id }));
  assert.ok(await c.categories.findOne({ _id: category._id }));
  console.log("Two-collection rollback and commit passed.");
}

async function checkReferences(c) {
  await c.users.insertMany([seller, admin]);
  await assert.rejects(c.users.insertOne({ ...buyer, ...record("users") }), duplicate);
  await assert.rejects(c.categories.insertOne({ ...category, ...record("categories") }), duplicate);
  await assert.rejects(c.products.insertOne({
    ...product, ...record("products"), sellerId: seller._id.toHexString(),
  }), invalid);
  await c.products.insertOne(product);
  const stored = await c.products.findOne({ _id: product._id });
  assert.ok(Long.isLong(stored.regular));
  assert.ok(stored.createdAt instanceof Date);
  assert.ok(stored.sellerId instanceof ObjectId);
  assert.ok(await c.users.findOne({ _id: stored.sellerId, role: "Seller" }));
  assert.ok(await c.categories.findOne({ _id: stored.categoryId, active: true }));
  await c.products.insertOne({ ...product, ...record("products"), deletedAt: now });
  const rows = await c.categories.aggregate(categoryPipeline).toArray();
  assert.equal(rows.find(row => row.id === category._id.toHexString()).productCount, 1);
  console.log("Unique email and slug, references, BSON values and category counts passed.");
}

async function checkApplications(c) {
  const application = () => ({
    ...record("sellerApplications"), buyerId: buyer._id, storeName: "Test",
    description: "Temporary", contact: buyer.email, status: "Pending",
  });
  const decision = { reviewedAt: now, reviewedBy: admin._id };
  await c.sellerApplications.insertOne({ ...application(), ...decision, status: "Rejected" });
  const results = await Promise.allSettled([application(), application()].map(
    item => c.sellerApplications.insertOne(item)));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.find(result => result.status === "rejected").reason.code, 11000);
  await assert.rejects(c.sellerApplications.insertOne({
    ...application(), ...decision, status: "Approved",
  }), duplicate);
  console.log("Reapplication and competing active applications passed.");
}

function order() {
  const base = record("orders");
  const key = base._id.toHexString();
  return {
    ...base, buyerId: buyer._id, buyerEmailSnapshot: buyer.email, events: [],
    items: [{
      productId: product._id, sellerId: seller._id, title: product.title, quantity: 1,
      privateKey: token, fileVersion: 1, regular: product.regular, discount: poisha(0),
      paidAmount: product.regular, commission: poisha(101), net: poisha(904),
    }],
    subtotal: product.regular, discount: poisha(0), total: product.regular, currency: "BDT",
    status: "Pending", idempotencyKey: key, requestFingerprint: key,
    payment: { gateway: "SSLCommerz", tranId: key, status: "Pending" },
  };
}

async function checkOrders(c) {
  function stripeOrder() {
    const pending = order();
    pending.payment.gateway = "Stripe";
    return pending;
  }
  await c.orders.insertMany([stripeOrder(), stripeOrder()]);
  const stripe = stripeOrder();
  Object.assign(stripe.payment, {
    checkoutSessionId: "cs_test_" + stripe.idempotencyKey,
    paymentIntentId: "pi_" + stripe.idempotencyKey,
    processedEventIds: ["evt_" + stripe.idempotencyKey],
  });
  await c.orders.insertOne(stripe);
  for (const field of ["checkoutSessionId", "paymentIntentId"]) {
    const repeated = stripeOrder();
    repeated.payment[field] = stripe.payment[field];
    await assert.rejects(c.orders.insertOne(repeated), duplicate);
    for (const bad of [null, "", " ", [], "invalid"]) {
      const item = stripeOrder();
      item.payment[field] = bad;
      await assert.rejects(c.orders.insertOne(item), invalid);
    }
  }
  const mixed = stripeOrder();
  mixed.payment.valId = token;
  await assert.rejects(c.orders.insertOne(mixed), invalid);
  const result = { status: "Completed", paidAt: now, "payment.status": "Paid",
    "payment.validationStatus": "succeeded", "payment.validatedCurrency": "BDT",
    "payment.validatedAt": now, "payment.validatedAmount": stripe.total };
  const filter = { _id: stripe._id };
  await assert.rejects(c.orders.updateOne(filter, { $set: { ...result, "payment.validatedAmount": poisha(1) } }), invalid);
  await assert.rejects(c.orders.updateOne(filter, { $set: result, $unset: { "payment.paymentIntentId": "" } }), invalid);
  assert.equal((await c.orders.updateOne(filter, { $set: result })).modifiedCount, 1);
  await c.orders.deleteOne(filter);
  console.log("Stripe optional IDs, unique indexes and settlement constraints passed.");

  const first = order();
  await c.orders.insertMany([first, order()]);
  await assert.rejects(c.orders.insertOne({ ...order(), payment: first.payment }), duplicate);
  await assert.rejects(c.orders.insertOne({ ...order(), idempotencyKey: first.idempotencyKey }), duplicate);
  await assert.rejects(c.orders.insertOne({ ...order(), items: [...first.items, ...first.items],
    subtotal: poisha(2010), total: poisha(2010) }), invalid);
  for (const valId of [null, " ", []]) {
    const bad = order();
    bad.payment.valId = valId;
    await assert.rejects(c.orders.insertOne(bad), invalid);
  }
  const paid = order();
  paid.status = "Completed";
  paid.paidAt = now;
  Object.assign(paid.payment, {
    status: "Paid", valId: token, validatedAt: now, validatedAmount: paid.total,
    validatedCurrency: "BDT", validationStatus: "VALID", risk: "0",
  });
  await c.orders.insertOne(paid);
  const repeated = order();
  repeated.payment.valId = token;
  await assert.rejects(c.orders.insertOne(repeated), duplicate);
  const other = order();
  await assert.rejects(c.orders.insertOne({
    ...paid, _id: other._id, idempotencyKey: other.idempotencyKey,
    payment: { ...paid.payment, tranId: other.payment.tranId, valId: other.idempotencyKey },
  }), duplicate);
  const review = {
    ...record("reviews"), buyerId: buyer._id, orderId: paid._id, productId: product._id,
    rating: 5, comment: "Temporary", status: "Visible",
  };
  assert.ok(await c.orders.findOne({
    _id: review.orderId, buyerId: review.buyerId, "items.productId": review.productId, "payment.status": "Paid",
  }));
  await c.reviews.insertOne(review);
  await assert.rejects(c.reviews.insertOne({ ...review, ...record("reviews") }), duplicate);
  console.log("Order, validation ID, license and review constraints passed.");
}

await runCommand(async connection => {
  assert.equal(await getDatabase(), connection);
  await closeDatabase();
  const [fresh, shared] = await Promise.all([getDatabase(), getDatabase()]);
  assert.notEqual(fresh.client, connection.client);
  assert.equal(fresh, shared);
  const { client, db, collections: c } = fresh;
  const inventory = await db.listCollections({}, { nameOnly: true }).toArray();
  console.log("Inventory", inventory.map(item => item.name).sort());
  const authModels = ["account", "session", "verification", "jwks"];
  assert.deepEqual(inventory.map(item => item.name).filter(name => !authModels.includes(name)).sort(), [...names].sort());
  await prepareCollections(db, true);
  for (const name of names) console.log(name, (await c[name].listIndexes().toArray()).map(i => i.name));
  const filter = { slug: { $in: catalog.map(([, slug]) => slug) } };
  const initial = await c.categories.find(filter).sort({ slug: 1 }).toArray();
  assert.equal(initial.length, catalog.length);
  await seedCategories(c.categories);
  assert.deepEqual(await c.categories.find(filter).sort({ slug: 1 }).toArray(), initial);
  try {
    await checkTransactions(client, c);
    await checkReferences(c);
    await checkApplications(c);
    await checkOrders(c);
    for (const cursor of [
      c.categories.find({ active: true }).sort({ displayOrder: 1, _id: 1 }),
      c.products.find({ status: "Approved", categoryId: category._id }).sort({ effectivePrice: 1, _id: 1 }),
    ]) {
      const plan = await cursor.explain("executionStats");
      console.log("Winning plan", JSON.stringify(plan.queryPlanner.winningPlan),
        "examined", plan.executionStats.totalDocsExamined);
    }
  } finally {
    // Never clear a whole collection, even after a failed assertion.
    const cleanup = await Promise.allSettled([...generated].map(([name, ids]) =>
      c[name].deleteMany({ _id: { $in: ids } })));
    assert.ok(cleanup.every(result => result.status === "fulfilled"), "Fixture cleanup failed");
  }
  console.log("Atlas verification passed. Review query plans above.");
});
