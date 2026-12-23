import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { Long, ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { env, readDatabaseEnv } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";
import { missingIndexes, seedCategories } from "../src/database/setup.ts";
import { validators } from "../src/database/validators.ts";
import { reviewPipeline } from "../src/modules/dashboard/seller-reviews.ts";
import { updateRating } from "../src/modules/reviews/ratings.ts";

// These checks insert fixture documents, so they may only ever run against the
// isolated test database, never against nexora_dev or production.
if (readDatabaseEnv(process.env).name !== "nexora_test") {
  throw new Error("Run the Seller fixture checks with MONGODB_DB_NAME=nexora_test.");
}

// Isolated fixture checks for GET /dashboard/seller/reviews and /reviews/products.
await runCommand(async ({ db, client, collections }) => {
  const { reviews, products, users, categories, orders } = collections;
  // Create only what this check writes, so the fixture database stays consistent.
  for (const [name, validator] of [
    ["reviews", validators.reviews], ["products", validators.products], ["orders", validators.orders],
  ]) {
    const found = await db.listCollections({ name }, { nameOnly: true }).toArray();
    if (!found.length) await db.createCollection(name, { validator });
  }
  for (const name of ["reviews", "products", "orders"]) {
    const missing = missingIndexes(name, await collections[name].listIndexes().toArray());
    if (missing.length) await collections[name].createIndexes(missing);
  }
  await seedCategories(categories);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const emails = [];
  const reviewIds = [];
  const orderIds = [];
  const productIds = [];

  async function request(path, method, body, auth = {}, expected = 200) {
    const headers = { origin: env.siteOrigin, "content-type": "application/json" };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = "Bearer " + auth.token;
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
    const text = await response.text();
    if (![expected].flat().includes(response.status)) {
      // Log the route and status only; response bodies may hold private data.
      console.error(path.replace(/[0-9a-f]{24}/g, ":id"), response.status);
      throw new Error("Unexpected status");
    }
    return { status: response.status, body: JSON.parse(text), headers: response.headers, cookies: response.headers.getSetCookie() };
  }

  // Only the generated fixture may receive a role other than Buyer.
  async function person(role, name = "Sales fixture") {
    const credentials = {
      email: new ObjectId().toHexString() + "@example.invalid",
      password: "Ab" + randomBytes(24).toString("hex"),
    };
    emails.push(credentials.email);
    const { body } = await request("/auth/sign-up/email", "POST", {
      ...credentials, image: "https://example.invalid/avatar", name,
    });
    const id = new ObjectId(body.user.id);
    const fields = role === "Seller"
      ? { role, store: { name: "Fixture store", description: "Fixture storefront" } }
      : { role };
    await users.updateOne({ _id: id, email: credentials.email }, { $set: fields });
    const signed = await request("/auth/sign-in/email", "POST", credentials);
    const cookie = signed.cookies.find(item => item.includes("session_token=")).split(";")[0];
    const token = (await request("/auth/token", "GET", undefined, { cookie })).body.token;
    return { id, credentials, name, token };
  }

  async function listing(seller, title, admin, now) {
    const _id = new ObjectId();
    productIds.push(_id);
    await products.insertOne({
      _id, sellerId: seller.id, categoryId: (await categories.findOne({}, { projection: { _id: 1 } }))._id,
      title, shortDescription: "Fixture listing", description: "Fixture listing used for the seller review check.",
      thumbnail: "https://i.ibb.co/fixture/cover.png",
      previews: ["https://i.ibb.co/fixture/preview.png"],
      file: { key: "products/" + seller.id.toHexString() + "/fixture.zip", type: "application/zip", bytes: 1024, version: 1 },
      regular: Long.fromNumber(500), effectivePrice: Long.fromNumber(500),
      tags: ["icons"], searchTerms: ["fixture listing"],
      status: "Approved", revision: 1, totalSales: 0, ratingCount: 0,
      reviewedBy: admin.id, reviewedAt: now, publishedAt: now, createdAt: now, updatedAt: now,
    });
    return _id;
  }

  // Recorded checkout amounts: commission is the recorded half-up 10% split.
  function sale({ seller, productId, title }) {
    const gross = 1000;
    const commission = Math.floor((gross + 5) / 10);
    return {
      productId, sellerId: seller.id, title, quantity: 1,
      privateKey: "hidden-key", fileVersion: 1,
      regular: Long.fromNumber(gross), discount: Long.fromNumber(0),
      paidAmount: Long.fromNumber(gross), commission: Long.fromNumber(commission),
      net: Long.fromNumber(gross - commission),
    };
  }

  // One paid order behind every review, so visibility rules alone decide what counts.
  function order({ buyer, seller, productId, title, paidAt }) {
    const _id = new ObjectId();
    orderIds.push(_id);
    const items = [sale({ seller, productId, title })];
    const total = Long.fromNumber(items[0].paidAmount.toNumber());
    return {
      _id, buyerId: buyer.id, buyerEmailSnapshot: buyer.credentials.email, items,
      subtotal: total, discount: Long.fromNumber(0), total, currency: "BDT",
      status: "Completed", createdAt: paidAt, updatedAt: paidAt, paidAt,
      idempotencyKey: "fixture-" + _id, requestFingerprint: "fixture-" + _id, events: [],
      payment: {
        gateway: "Stripe", tranId: "tran-" + _id, status: "Paid",
        checkoutSessionId: "cs_test_" + _id.toHexString(), paymentIntentId: "pi_" + _id.toHexString(),
        validatedAt: paidAt, validatedAmount: total, validatedCurrency: "BDT",
        validationStatus: "succeeded",
      },
    };
  }

  function review({ buyer, order: placed, productId, rating, comment, createdAt, status = "Visible", moderator }) {
    const _id = new ObjectId();
    reviewIds.push(_id);
    return {
      _id, buyerId: buyer.id, productId, orderId: placed._id, rating, comment, status,
      createdAt, updatedAt: createdAt,
      ...(status === "Deleted" && { deletedAt: createdAt }),
      ...(status === "Moderated" && {
        moderatedBy: moderator.id, moderatedAt: createdAt, moderationReason: "Fixture moderation",
      }),
    };
  }

  try {
    const sellerA = await person("Seller", "Amina Rahman");
    const sellerB = await person("Seller", "Bashir Ahmed");
    const empty = await person("Seller", "Chitra Das");
    const buyer1 = await person("Buyer", "Taylor Blake");
    const buyer2 = await person("Buyer", "Noor Islam");
    const buyer3 = await person("Buyer", "Rafi Karim");
    const buyer4 = await person("Buyer", "Sana Chowdhury");
    const admin = await person("Admin", "Site Admin");
    const day = number => new Date("2026-12-" + number + "T10:00:00Z");

    const alpha = await listing(sellerA, "Alpha icon pack", admin, day(10));
    const beta = await listing(sellerA, "Beta UI kit", admin, day(10));
    const gamma = await listing(sellerB, "Gamma template", admin, day(10));

    // One paid order behind every review, so the visibility rules alone decide
    // what the overview, the review screens and the product pages count.
    const placements = {
      newest: order({ buyer: buyer1, seller: sellerA, productId: alpha, title: "Alpha icon pack", paidAt: day(18) }),
      recent: order({ buyer: buyer3, seller: sellerA, productId: beta, title: "Beta UI kit", paidAt: new Date("2026-12-17T11:30:00Z") }),
      foreign: order({ buyer: buyer3, seller: sellerB, productId: gamma, title: "Gamma template", paidAt: new Date("2026-12-17T12:30:00Z") }),
      second: order({ buyer: buyer2, seller: sellerA, productId: alpha, title: "Alpha icon pack", paidAt: day(16) }),
      fourth: order({ buyer: buyer1, seller: sellerA, productId: beta, title: "Beta UI kit", paidAt: day(15) }),
      removed: order({ buyer: buyer2, seller: sellerA, productId: beta, title: "Beta UI kit", paidAt: day(14) }),
      moderated: order({ buyer: buyer4, seller: sellerA, productId: alpha, title: "Alpha icon pack", paidAt: day(13) }),
      blocked: order({ buyer: buyer4, seller: sellerA, productId: beta, title: "Beta UI kit", paidAt: day(12) }),
    };

    // Newest first: r1, r7, r3, r2 for Seller A. The rest must stay hidden.
    // The blocked author's review is recent enough to reach the overview's
    // recent list, so a missing author check would leak its comment.
    const fixtures = [
      review({ buyer: buyer1, order: placements.newest, productId: alpha, rating: 5, comment: "Exactly what I needed.", createdAt: day(18) }),
      review({ buyer: buyer3, order: placements.recent, productId: beta, rating: 3, comment: "Solid, minor nitpicks.", createdAt: new Date("2026-12-17T11:00:00Z") }),
      review({ buyer: buyer3, order: placements.foreign, productId: gamma, rating: 5, comment: "Seller B only.", createdAt: new Date("2026-12-17T12:00:00Z") }),
      review({ buyer: buyer2, order: placements.second, productId: alpha, rating: 2, comment: "Not for my workflow.", createdAt: day(16) }),
      review({ buyer: buyer1, order: placements.fourth, productId: beta, rating: 4, comment: "Good value.", createdAt: day(15) }),
      review({ buyer: buyer2, order: placements.removed, productId: beta, rating: 1, comment: "Removed by the buyer.", createdAt: day(14), status: "Deleted" }),
      review({ buyer: buyer4, order: placements.moderated, productId: alpha, rating: 1, comment: "Hidden by moderation.", createdAt: day(13), status: "Moderated", moderator: admin }),
      review({ buyer: buyer4, order: placements.blocked, productId: beta, rating: 3, comment: "Blocked author.", createdAt: day(17) }),
    ];
    await reviews.insertMany(fixtures);
    await orders.insertMany(Object.values(placements));
    const [newest, recent, foreign, second, fourth] = fixtures;

    // Recompute the denormalized ratings exactly as a review write would.
    const ratingSession = client.startSession();
    try {
      for (const product of [alpha, beta, gamma]) await updateRating(collections, product, ratingSession);
    } finally {
      await ratingSession.endSession();
    }

    // With the author still active the product page counts all three Beta reviews.
    const beforeBlock = (await request("/products/" + beta, "GET")).body.data;
    assert.equal(beforeBlock.ratingCount, 3);
    assert.ok(Math.abs(beforeBlock.averageRating - 10 / 3) < 1e-9);

    // Blocking through the admin endpoint refreshes the rating in the same change.
    await request("/admin/users/" + buyer4.id + "/status", "PATCH", { status: "Blocked" }, admin, 200);
    const afterBlock = (await request("/products/" + beta, "GET")).body.data;
    assert.equal(afterBlock.ratingCount, 2);
    assert.equal(afterBlock.averageRating, 3.5);

    const path = "/dashboard/seller/reviews";
    const options = path + "/products";

    // 1. Only this Seller's visible reviews, newest first, with public fields alone.
    // Five rows match Seller A's products; the blocked author's row must not even count.
    const first = await request(path, "GET", undefined, sellerA);
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(first.body.meta, { total: 4, page: 1, pageSize: 12, totalPages: 1 });
    assert.deepEqual(first.body.data.map(row => row.reviewer),
      ["Taylor Blake", "Rafi Karim", "Noor Islam", "Taylor Blake"]);
    assert.deepEqual(first.body.data.map(row => row.product),
      ["Alpha icon pack", "Beta UI kit", "Alpha icon pack", "Beta UI kit"]);
    assert.deepEqual(first.body.data.map(row => row.rating), [5, 3, 2, 4]);
    assert.deepEqual(Object.keys(first.body.data[0]).sort(),
      ["comment", "createdAt", "id", "product", "productId", "rating", "reviewer"]);
    const report = JSON.stringify(first.body);
    assert.doesNotMatch(report, /buyerId|orderId|@example\.invalid|Moderated|Deleted|Blocked|Gamma/);
    assert.equal(first.body.data[0].id, newest._id.toHexString());
    assert.equal(first.body.data[0].productId, alpha.toHexString());

    // 2. Visibility follows moderation for the same review.
    await reviews.updateOne({ _id: newest._id }, {
      $set: { status: "Moderated", moderatedBy: admin.id, moderatedAt: new Date(), moderationReason: "Fixture moderation" },
    });
    const moderated = await request(path, "GET", undefined, sellerA);
    assert.equal(moderated.body.meta.total, 3);
    assert.ok(!JSON.stringify(moderated.body).includes(newest._id.toHexString()));
    await reviews.updateOne({ _id: newest._id }, { $set: { status: "Visible" } });
    assert.equal((await request(path, "GET", undefined, sellerA)).body.meta.total, 4);

    // 3. Rating and product filters, including a foreign listing that matches nothing.
    assert.equal((await request(path + "?rating=5", "GET", undefined, sellerA)).body.meta.total, 1);
    assert.equal((await request(path + "?rating=3", "GET", undefined, sellerA)).body.data[0].comment, "Solid, minor nitpicks.");
    const noRated = await request(path + "?rating=1", "GET", undefined, sellerA);
    assert.deepEqual(noRated.body, { data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 } });
    const byProduct = await request(path + "?productId=" + alpha, "GET", undefined, sellerA);
    assert.deepEqual(byProduct.body.data.map(row => row.comment), ["Exactly what I needed.", "Not for my workflow."]);
    assert.equal((await request(path + "?productId=" + beta, "GET", undefined, sellerA)).body.meta.total, 2);
    assert.equal((await request(path + "?productId=" + gamma, "GET", undefined, sellerA)).body.meta.total, 0);
    assert.equal((await request(path + "?productId=" + new ObjectId(), "GET", undefined, sellerA)).body.meta.total, 0);

    // 4. Malformed filters are refused.
    for (const query of ["productId=nope", "productId=" + "a".repeat(23), "rating=0", "rating=6",
      "rating=3.5", "rating=five", "page=1&pageSize=51", "page=0", "x=1"]) {
      await request(path + "?" + query, "GET", undefined, sellerA, 400);
    }

    // 5. Stable pagination keeps tied dates in one order.
    const pageOne = await request(path + "?pageSize=3", "GET", undefined, sellerA);
    const pageTwo = await request(path + "?pageSize=3&page=2", "GET", undefined, sellerA);
    assert.deepEqual(pageOne.body.meta, { total: 4, page: 1, pageSize: 3, totalPages: 2 });
    assert.deepEqual([...pageOne.body.data, ...pageTwo.body.data].map(row => row.id),
      [newest, recent, second, fourth].map(item => item._id.toHexString()));
    assert.deepEqual((await request(path + "?pageSize=3", "GET", undefined, sellerA)).body, pageOne.body);

    // 6. Another Seller sees only their own review and an empty Seller sees none.
    const other = await request(path, "GET", undefined, sellerB);
    assert.equal(other.body.meta.total, 1);
    assert.equal(other.body.data[0].id, foreign._id.toHexString());
    assert.equal(other.body.data[0].product, "Gamma template");
    assert.equal(other.body.data[0].reviewer, "Rafi Karim");
    assert.deepEqual((await request(path, "GET", undefined, empty)).body,
      { data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 } });

    // 7. The product filter offers this Seller's catalogue only.
    const catalogue = await request(options, "GET", undefined, sellerA);
    assert.equal(catalogue.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(catalogue.body, { data: [
      { id: alpha.toHexString(), title: "Alpha icon pack" },
      { id: beta.toHexString(), title: "Beta UI kit" },
    ] });
    assert.deepEqual((await request(options, "GET", undefined, sellerB)).body,
      { data: [{ id: gamma.toHexString(), title: "Gamma template" }] });
    assert.deepEqual((await request(options, "GET", undefined, empty)).body, { data: [] });
    assert.doesNotMatch(JSON.stringify(catalogue.body), /sellerId|@example\.invalid/);
    await request(options + "?page=1", "GET", undefined, sellerA, 400);

    // 8. Missing sessions and other roles are refused on both endpoints.
    for (const endpoint of [path, options]) {
      await request(endpoint, "GET", undefined, {}, 401);
      await request(endpoint, "GET", undefined, buyer1, 403);
      await request(endpoint, "GET", undefined, admin, 403);
      await request(endpoint, "GET", undefined, { token: "not-a-token" }, 401);
    }

    // 9. One visibility rule across the overview, the review screen and product pages.
    const overview = (await request("/dashboard/seller", "GET", undefined, sellerA)).body.data.analytics;
    const screen = await request(path, "GET", undefined, sellerA);
    const visibleRatings = screen.body.data.map(row => row.rating);
    assert.equal(overview.reviewCount, screen.body.meta.total);
    assert.equal(overview.reviewCount, 4);
    assert.equal(overview.averageRating,
      visibleRatings.reduce((sum, value) => sum + value, 0) / visibleRatings.length);
    assert.equal(overview.averageRating, 3.5);
    assert.ok(!JSON.stringify(overview).includes("Blocked author."));
    assert.ok(!JSON.stringify(overview).includes("Hidden by moderation."));
    assert.ok(!JSON.stringify(overview).includes("Removed by the buyer."));
    const betaBest = overview.bestSellers.find(row => row.productId === beta.toHexString());
    assert.equal(betaBest.reviewCount, 2);

    // The product page summary and its public review list show the same set.
    const detail = (await request("/products/" + beta, "GET")).body.data;
    const listed = await request("/products/" + beta + "/reviews", "GET");
    assert.equal(detail.ratingCount, listed.body.meta.total);
    assert.equal(detail.ratingCount, 2);
    assert.deepEqual(listed.body.data.map(row => row.rating).sort(), [3, 4]);

    // The second Seller agrees with itself on all three surfaces too.
    const otherOverview = (await request("/dashboard/seller", "GET", undefined, sellerB)).body.data.analytics;
    const otherScreen = await request(path, "GET", undefined, sellerB);
    assert.equal(otherOverview.reviewCount, otherScreen.body.meta.total);
    assert.equal(otherOverview.reviewCount, 1);
    assert.equal(otherOverview.averageRating, 5);
    assert.equal((await request("/products/" + gamma, "GET")).body.data.ratingCount, 1);
    assert.equal((await request("/products/" + gamma + "/reviews", "GET")).body.meta.total, 1);

    // Restoring the account restores its rating contribution everywhere.
    await request("/admin/users/" + buyer4.id + "/status", "PATCH", { status: "Active" }, admin, 200);
    const restored = (await request("/products/" + beta, "GET")).body.data;
    assert.equal(restored.ratingCount, 3);
    assert.ok(Math.abs(restored.averageRating - 10 / 3) < 1e-9);

    // 10. The review filter runs on the product, status and date index.
    const plan = await reviews
      .aggregate(reviewPipeline([alpha, beta], {}, { page: 1, pageSize: 10 }))
      .explain("executionStats");
    const planners = [];
    (function walk(node) {
      if (!node || typeof node !== "object") return;
      if (node.queryPlanner) planners.push(node);
      for (const value of Object.values(node)) walk(value);
    })(plan);
    const cursor = planners.find(entry => {
      const text = JSON.stringify(entry);
      return text.includes("reviews") && !text.includes("products") && !text.includes("users");
    });
    assert.ok(cursor, "expected a query planner for the reviews collection");
    const cursorText = JSON.stringify(cursor);
    assert.ok(cursorText.includes("IXSCAN"), "expected an index scan");
    assert.ok(!cursorText.includes("COLLSCAN"), "expected no collection scan on reviews");
    const indexNames = [];
    (function walkIndexes(node) {
      if (!node || typeof node !== "object") return;
      if (typeof node.indexName === "string") indexNames.push(node.indexName);
      for (const value of Object.values(node)) walkIndexes(value);
    })(cursor);
    assert.ok(indexNames.length, "expected an index name");
    const stats = cursor.executionStats;
    assert.ok(stats, "expected execution stats");
    console.log("Explain used " + [...new Set(indexNames)].join(", ") + " with keys=" +
      stats.totalKeysExamined + " docs=" + stats.totalDocsExamined + " returned=" + stats.nReturned);

    console.log("Verified Seller isolation, visible-only reviews and permitted reviewer identity.");
    console.log("Verified moderation and blocked-author visibility, rating and product filters and malformed input.");
    console.log("Verified catalogue options, empty states, pagination stability and role denial.");
    console.log("Verified one visibility rule across the overview, the review screen, product pages and block/unblock.");
  } catch (error) {
    console.error("Seller reviews check failed", error.name, error.stack?.match(/seller-reviews\.atlas\.mjs:\d+/)?.[0]);
    throw error;
  } finally {
    // Fixture data goes first, so a shutdown error can never leave rows behind.
    try {
      await reviews.deleteMany({ _id: { $in: reviewIds } });
      await orders.deleteMany({ _id: { $in: orderIds } });
      await products.deleteMany({ _id: { $in: productIds } });
      for (const user of await users.find({ email: { $in: emails } }).toArray()) {
        await db.collection("session").deleteMany({ userId: user._id });
        await db.collection("account").deleteMany({ userId: user._id });
        await users.deleteOne({ _id: user._id, email: user.email });
      }
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  }
});
