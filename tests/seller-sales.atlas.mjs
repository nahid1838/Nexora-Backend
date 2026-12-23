import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { Long, ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { env, readDatabaseEnv } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";
import { missingIndexes, seedCategories } from "../src/database/setup.ts";
import { validators } from "../src/database/validators.ts";
import { registrationMonths } from "../src/modules/dashboard/dashboard.service.ts";
import { salesPipeline } from "../src/modules/dashboard/seller-sales.ts";

const dhakaMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit" });
const monthOf = date => dhakaMonth.format(date);

// These checks insert fixture documents, so they may only ever run against the
// isolated test database, never against nexora_dev or production.
if (readDatabaseEnv(process.env).name !== "nexora_test") {
  throw new Error("Run the Seller fixture checks with MONGODB_DB_NAME=nexora_test.");
}

// Isolated fixture checks for GET /dashboard/seller/sales, /earnings and /earnings/transactions.
await runCommand(async ({ db, collections }) => {
  const { orders, products, users, categories } = collections;
  // Create only what this check writes, so the fixture database stays consistent.
  for (const [name, validator] of [["orders", validators.orders], ["products", validators.products]]) {
    const found = await db.listCollections({ name }, { nameOnly: true }).toArray();
    if (!found.length) await db.createCollection(name, { validator });
  }
  const missing = missingIndexes("orders", await orders.listIndexes().toArray());
  if (missing.length) await orders.createIndexes(missing);
  await seedCategories(categories);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const emails = [];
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
  async function person(role) {
    const credentials = {
      email: new ObjectId().toHexString() + "@example.invalid",
      password: "Ab" + randomBytes(24).toString("hex"),
    };
    emails.push(credentials.email);
    const { body } = await request("/auth/sign-up/email", "POST", {
      ...credentials, image: "https://example.invalid/avatar", name: "Sales fixture",
    });
    const id = new ObjectId(body.user.id);
    const fields = role === "Seller"
      ? { role, store: { name: "Fixture store", description: "Fixture storefront" } }
      : { role };
    await users.updateOne({ _id: id, email: credentials.email }, { $set: fields });
    const signed = await request("/auth/sign-in/email", "POST", credentials);
    const cookie = signed.cookies.find(item => item.includes("session_token=")).split(";")[0];
    const token = (await request("/auth/token", "GET", undefined, { cookie })).body.token;
    return { id, credentials, token };
  }

  // Recorded checkout amounts: commission is the recorded half-up 10% split.
  function sale({ seller, title, gross, productId }) {
    const commission = Math.floor((gross + 5) / 10);
    return {
      productId: productId ?? new ObjectId(),
      sellerId: seller.id,
      title,
      quantity: 1,
      privateKey: "hidden-key",
      fileVersion: 1,
      regular: Long.fromNumber(gross),
      discount: Long.fromNumber(0),
      paidAmount: Long.fromNumber(gross),
      commission: Long.fromNumber(commission),
      net: Long.fromNumber(gross - commission),
    };
  }

  function order({ buyer, lines, paidAt, paid = true }) {
    const _id = new ObjectId();
    orderIds.push(_id);
    const items = lines.map(sale);
    const total = items.reduce((sum, item) => sum + item.paidAmount.toNumber(), 0);
    return {
      _id, buyerId: buyer.id, buyerEmailSnapshot: buyer.credentials.email, items,
      subtotal: Long.fromNumber(items.reduce((sum, item) => sum + item.regular.toNumber(), 0)),
      discount: Long.fromNumber(0), total: Long.fromNumber(total), currency: "BDT",
      status: paid ? "Completed" : "Pending",
      createdAt: paidAt ?? new Date("2026-12-20T00:00:00Z"), updatedAt: paidAt ?? new Date("2026-12-20T00:00:00Z"),
      idempotencyKey: "fixture-" + _id, requestFingerprint: "fixture-" + _id, events: [],
      ...(paid && { paidAt }),
      payment: paid ? {
        gateway: "Stripe", tranId: "tran-" + _id, status: "Paid",
        checkoutSessionId: "cs_test_" + _id.toHexString(), paymentIntentId: "pi_" + _id.toHexString(),
        validatedAt: paidAt, validatedAmount: Long.fromNumber(total), validatedCurrency: "BDT",
        validationStatus: "succeeded",
      } : { gateway: "Stripe", tranId: "tran-" + _id, status: "Pending" },
    };
  }

  try {
    const sellerA = await person("Seller");
    const sellerB = await person("Seller");
    const empty = await person("Seller");
    const buyer = await person("Buyer");
    const admin = await person("Admin");

    const now = new Date("2026-12-20T00:00:00Z");
    const productId = new ObjectId();
    productIds.push(productId);
    const categoryId = (await categories.findOne({}, { projection: { _id: 1 } }))._id;
    // The listing title changes after checkout; the order keeps its snapshot.
    await products.insertOne({
      _id: productId, sellerId: sellerA.id, categoryId,
      title: "Historical icon pack", shortDescription: "Fixture listing",
      description: "Fixture listing used for the purchased snapshot check.",
      thumbnail: "https://i.ibb.co/fixture/cover.png",
      previews: ["https://i.ibb.co/fixture/preview.png"],
      file: { key: "products/" + sellerA.id.toHexString() + "/fixture.zip", type: "application/zip", bytes: 1024, version: 1 },
      regular: Long.fromNumber(777), effectivePrice: Long.fromNumber(777),
      tags: ["icons"], searchTerms: ["historical icon pack"],
      status: "Approved", revision: 1, totalSales: 0, ratingCount: 0,
      reviewedBy: admin.id, reviewedAt: now, publishedAt: now, createdAt: now, updatedAt: now,
    });
    await products.updateOne({ _id: productId }, { $set: { title: "Renamed after checkout", revision: 2 } });

    // O1 mixes both Sellers. O2 is unpaid. O3 sits on the Dhaka day boundary.
    const fixtures = [
      order({ buyer, paidAt: new Date("2026-12-15T09:00:00Z"), lines: [{ seller: sellerA, title: "Historical icon pack", gross: 777, productId }] }),
      order({ buyer, paidAt: new Date("2026-12-10T12:00:00Z"), lines: [
        { seller: sellerA, title: "Alpha pack", gross: 1005 },
        { seller: sellerB, title: "Beta kit", gross: 2000 },
      ] }),
      order({ buyer, paidAt: new Date("2026-11-30T18:00:00.000Z"), lines: [{ seller: sellerA, title: "Boundary asset", gross: 999 }] }),
      order({ buyer, paidAt: new Date("2026-11-30T17:59:59.999Z"), lines: [{ seller: sellerA, title: "November asset", gross: 1015 }] }),
      order({ buyer, paid: false, lines: [{ seller: sellerA, title: "Unpaid asset", gross: 500 }] }),
    ];
    await orders.insertMany(fixtures);
    const [newest, mixed, boundary, before, unpaid] = fixtures;

    const sales = "/dashboard/seller/sales";
    const earnings = "/dashboard/seller/earnings";
    const transactions = earnings + "/transactions";

    // 1. Only this Seller's completed, paid lines, newest first.
    const first = await request(sales, "GET", undefined, sellerA);
    assert.equal(first.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(first.body.meta, { total: 4, page: 1, pageSize: 12, totalPages: 1 });
    assert.deepEqual(first.body.data.map(row => row.title),
      ["Historical icon pack", "Alpha pack", "Boundary asset", "November asset"]);
    const mixedLine = first.body.data[1];
    assert.equal(mixedLine.orderId, mixed._id.toHexString());
    // 2. The mixed order reports only this Seller's line, not the whole order.
    assert.equal(mixedLine.gross, 1005);
    assert.equal(mixedLine.commission, 101);
    assert.equal(mixedLine.net, 904);
    const report = JSON.stringify(first.body);
    assert.doesNotMatch(report, /Beta kit|hidden-key|buyerEmail|privateKey|checkoutSessionId|paymentIntentId|idempotencyKey|sellerId/);

    // 3. Unpaid attempts are excluded and every line reconciles.
    assert.ok(!report.includes("Unpaid asset"));
    for (const row of first.body.data) assert.equal(row.gross, row.commission + row.net, row.title);
    assert.deepEqual(first.body.data.map(row => [row.gross, row.commission, row.net]),
      [[777, 78, 699], [1005, 101, 904], [999, 100, 899], [1015, 102, 913]]);

    // 4. Purchased snapshot titles survive a later listing rename.
    assert.equal(first.body.data[0].title, "Historical icon pack");

    // 5. Dhaka date boundaries are inclusive on both ends.
    const december = await request(sales + "?from=2026-12-01&to=2026-12-31", "GET", undefined, sellerA);
    assert.deepEqual(december.body.data.map(row => row.title),
      ["Historical icon pack", "Alpha pack", "Boundary asset"]);
    const november = await request(sales + "?from=2026-11-30&to=2026-11-30", "GET", undefined, sellerA);
    assert.equal(november.body.meta.total, 1);
    assert.equal(november.body.data[0].title, "November asset");
    for (const query of ["from=2026-02-30", "from=12/01/2026", "to=2026-12-31&from=2026-12-31&x=1",
      "from=2026-12-31&to=2026-12-01", "q=" + "x".repeat(101), "page=0", "pageSize=51"]) {
      await request(sales + "?" + query, "GET", undefined, sellerA, 400);
    }

    // 6. Order reference and snapshot title search, with a distinct no-match result.
    const byTitle = await request(sales + "?q=pack", "GET", undefined, sellerA);
    assert.deepEqual(byTitle.body.data.map(row => row.title), ["Historical icon pack", "Alpha pack"]);
    const byReference = await request(sales + "?q=" + mixed._id, "GET", undefined, sellerA);
    assert.equal(byReference.body.meta.total, 1);
    assert.equal(byReference.body.data[0].orderId, mixed._id.toHexString());
    const noMatch = await request(sales + "?q=not-a-real-order", "GET", undefined, sellerA);
    assert.deepEqual(noMatch.body, { data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 } });
    assert.equal((await request(sales + "?q=Beta", "GET", undefined, sellerA)).body.meta.total, 0);

    // 7. Stable pagination keeps tied dates in one order.
    const pageOne = await request(sales + "?pageSize=2", "GET", undefined, sellerA);
    const pageTwo = await request(sales + "?pageSize=2&page=2", "GET", undefined, sellerA);
    const pageThree = await request(sales + "?pageSize=2&page=3", "GET", undefined, sellerA);
    assert.deepEqual(pageOne.body.meta, { total: 4, page: 1, pageSize: 2, totalPages: 2 });
    assert.deepEqual([...pageOne.body.data, ...pageTwo.body.data].map(row => row.title),
      ["Historical icon pack", "Alpha pack", "Boundary asset", "November asset"]);
    assert.deepEqual(pageThree.body, { data: [], meta: { total: 4, page: 3, pageSize: 2, totalPages: 2 } });
    assert.deepEqual((await request(sales + "?pageSize=2", "GET", undefined, sellerA)).body, pageOne.body);

    // 8. Earnings lead with estimated net and never infer a withdrawable balance.
    const summary = await request(earnings, "GET", undefined, sellerA);
    assert.equal(summary.headers.get("cache-control"), "private, no-store");
    const months = registrationMonths(new Date());
    const expectedMonthly = Object.fromEntries(months.map(month =>
      [month, { month, units: 0, gross: 0, commission: 0, net: 0 }]));
    for (const row of first.body.data) {
      const bucket = expectedMonthly[monthOf(new Date(row.paidAt))];
      if (!bucket) continue;
      bucket.units += row.quantity;
      bucket.gross += row.gross;
      bucket.commission += row.commission;
      bucket.net += row.net;
    }
    assert.deepEqual(summary.body.data, {
      units: 4, gross: 3796, commission: 381, net: 3415, availableBalance: null,
      monthly: months.map(month => expectedMonthly[month]),
    });
    assert.equal(summary.body.data.gross, summary.body.data.commission + summary.body.data.net);

    // 9. The same period matches the 15.01 overview totals.
    const overview = await request("/dashboard/seller", "GET", undefined, sellerA);
    assert.equal(overview.body.data.analytics.gross, summary.body.data.gross);
    assert.equal(overview.body.data.analytics.net, summary.body.data.net);
    assert.equal(overview.body.data.analytics.units, summary.body.data.units);

    // 10. Verified transaction history shows one row per order with reconciled shares.
    const history = await request(transactions + "?pageSize=3", "GET", undefined, sellerA);
    assert.equal(history.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(history.body.meta, { total: 4, page: 1, pageSize: 3, totalPages: 2 });
    assert.deepEqual(history.body.data.map(row => row.reference),
      [newest, mixed, boundary].map(item => item._id.toHexString()));
    for (const row of history.body.data) {
      assert.equal(row.gross, row.fee + row.share);
      assert.ok(row.date);
    }
    assert.equal(history.body.data[1].gross, 1005, "mixed order reports only this Seller's share");
    const secondPage = await request(transactions + "?pageSize=3&page=2", "GET", undefined, sellerA);
    assert.deepEqual(secondPage.body.data.map(row => row.reference), [before._id.toHexString()]);
    assert.equal((await request(transactions + "?page=1&limit=2", "GET", undefined, sellerA, 400)).status, 400);

    // 11. Another Seller sees only their own line and an empty Seller sees nothing.
    const other = await request(sales, "GET", undefined, sellerB);
    assert.equal(other.body.meta.total, 1);
    assert.equal(other.body.data[0].title, "Beta kit");
    assert.equal(other.body.data[0].gross, 2000);
    assert.equal((await request(earnings, "GET", undefined, sellerB)).body.data.gross, 2000);
    assert.equal((await request(transactions, "GET", undefined, sellerB)).body.meta.total, 1);

    // 12. An empty account reports zero everywhere and never invents a balance.
    const blankSales = await request(sales, "GET", undefined, empty);
    assert.deepEqual(blankSales.body, { data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 } });
    const blankSummary = await request(earnings, "GET", undefined, empty);
    assert.deepEqual(blankSummary.body.data, {
      units: 0, gross: 0, commission: 0, net: 0, availableBalance: null,
      monthly: months.map(month => ({ month, units: 0, gross: 0, commission: 0, net: 0 })),
    });
    const blankHistory = await request(transactions, "GET", undefined, empty);
    assert.deepEqual(blankHistory.body, { data: [], meta: { total: 0, page: 1, pageSize: 12, totalPages: 0 } });

    // 13. Missing sessions and other roles are refused.
    for (const path of [sales, earnings, transactions]) {
      await request(path, "GET", undefined, {}, 401);
      await request(path, "GET", undefined, buyer, 403);
      await request(path, "GET", undefined, admin, 403);
      await request(path, "GET", undefined, { token: "not-a-token" }, 401);
    }
    // The unpaid order stays invisible even though it belongs to this Seller.
    assert.equal((await request(sales + "?q=" + unpaid._id, "GET", undefined, sellerA)).body.meta.total, 0);

    // 14. The reporting filter runs on the seller, payment and paid date index.
    const plan = await orders
      .aggregate(salesPipeline(sellerA.id, {}, "", { page: 1, pageSize: 5 }))
      .explain("executionStats");
    const planText = JSON.stringify(plan);
    assert.ok(planText.includes("items.sellerId_1_payment.status_1_paidAt_-1"), "expected the seller reporting index");
    assert.ok(!planText.includes("COLLSCAN"), "expected no collection scan");
    // Record the examined counts from every stage that reports them.
    const examined = [];
    (function walk(node) {
      if (!node || typeof node !== "object") return;
      if (typeof node.totalKeysExamined === "number" && typeof node.totalDocsExamined === "number") {
        examined.push(node);
      }
      for (const value of Object.values(node)) walk(value);
    })(plan);
    assert.ok(examined.length, "expected execution stats");
    console.log("Explain examined keys=" + examined.map(row => row.totalKeysExamined).join("+") +
      " docs=" + examined.map(row => row.totalDocsExamined).join("+") +
      " returned=" + examined.map(row => row.nReturned).join("+"));

    console.log("Verified seller sales lines, mixed orders, unpaid exclusion, rounding and snapshot titles.");
    console.log("Verified Dhaka date boundaries, reference and title search, stable pagination and empty accounts.");
    console.log("Verified earnings totals against the overview, withdrawable balance labels and transaction history.");
    console.log("Verified role denial and private fields. Explain used items.sellerId_1_payment.status_1_paidAt_-1 without COLLSCAN.");
  } catch (error) {
    console.error("Seller reporting check failed", error.name, error.stack?.match(/seller-sales\.atlas\.mjs:\d+/)?.[0]);
    throw error;
  } finally {
    // Fixture data goes first, so a shutdown error can never leave rows behind.
    try {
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
