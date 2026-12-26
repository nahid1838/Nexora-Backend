import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { Long, ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { privateStorage } from "../src/integrations/storage/supabase.ts";
import { preparePendingOrder } from "../src/modules/checkout/pending-order.ts";
import { verifySettlement } from "./settlement.atlas.mjs";
import { catalogPipeline } from "../src/modules/products/products.catalog.ts";
import { env } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";
import { sellerProductRoutes } from "../src/modules/products/products.routes.ts";
import { errorHandler } from "../src/middleware/errorHandler.ts";
import { checkOrigin } from "../src/middleware/checkOrigin.ts";

// One harmless hello.txt archive. All uploaded objects stay in this process.
const zip = Buffer.from("UEsDBBQAAAAIALaxk10RLPlRCwAAAAkAAAAJAAAAaGVsbG8udHh0C0ktLlFISSxJBABQSwECFAAUAAAACAC2sZNdESz5UQsAAAAJAAAACQAAAAAAAAAAAAAAAAAAAAAAaGVsbG8udHh0UEsFBgAAAAABAAEANwAAADIAAAAAAA==", "base64");

async function measureCatalog(products, match, sort) {
  const pipeline = catalogPipeline("public", match, sort, 1, 6);
  const plan = await products.aggregate(pipeline).explain("executionStats");
  const cursor = plan.stages?.find(stage => stage.$cursor)?.$cursor ?? plan;
  const stats = cursor.executionStats;
  const indexes = new Set();
  function collectIndexes(stage) {
    if (!stage || typeof stage !== "object") return;
    if (stage.indexName) indexes.add(stage.indexName);
    for (const value of Object.values(stage)) collectIndexes(value);
  }
  collectIndexes(cursor.queryPlanner.winningPlan);
  console.log("Catalog", sort, [...indexes].join(", ") || "scan",
    stats.totalKeysExamined, "keys", stats.totalDocsExamined, "docs", stats.executionTimeMillis, "ms");
}

await runCommand(async ({ db, collections }) => {
  const files = new Map();
  const connect = async () => ({
    put: async (key, bytes) => files.set(key, bytes),
    remove: async key => files.delete(key),
  });
  const api = express();
  api.use("/api/seller/products", checkOrigin, express.json(), sellerProductRoutes(connect));
  api.use(errorHandler);
  api.use(app);
  const server = api.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const emails = [];
  const orderId = new ObjectId();
  const pendingKey = "v2:" + new ObjectId().toHexString();
  let reviewId = new ObjectId();
  const { users, products, categories } = collections;

  async function request(path, method, actor, body, expected = 200) {
    const headers = { origin: env.siteOrigin };
    if (actor?.token) headers.authorization = "Bearer " + actor.token;
    if (actor?.cookie) headers.cookie = actor.cookie;
    if (body && !(body instanceof FormData)) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(body);
    }
    const response = await fetch(base + path, { method, headers, body });
    assert.ok([expected].flat().includes(response.status), method + " returned " + response.status);
    const result = response.status === 204 ? {} : await response.json();
    return { ...result, status: response.status, cookies: response.headers.getSetCookie() };
  }

  async function account(role) {
    const email = new ObjectId().toHexString() + "@example.invalid";
    emails.push(email);
    const credentials = { email, password: "Aa" + randomBytes(24).toString("hex") };
    const signup = await request("/auth/sign-up/email", "POST", null, {
      ...credentials, name: "Temporary member", image: "https://example.invalid/image",
    });
    const id = new ObjectId(signup.user.id);
    if (role !== "Buyer") {
      const store = { name: "Test studio", description: "Test listing" };
      await users.updateOne({ _id: id, email }, { $set: { role, ...(role === "Seller" ? { store } : {}) } });
    }
    const login = await request("/auth/sign-in/email", "POST", null, credentials);
    const cookie = login.cookies.find(value => value.includes("session_token=")).split(";")[0];
    const { token } = await request("/auth/token", "GET", { cookie });
    return { id, token };
  }

  function multipart(fields, includeFile = false) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    if (includeFile) form.set("file", new Blob([zip], { type: "application/zip" }), "sample.zip");
    return form;
  }

  try {
    const seller = await account("Seller");
    const other = await account("Seller");
    const buyer = await account("Buyer");
    const admin = await account("Admin");
    const dashboard = "/dashboard/admin";
    const sellerDashboard = "/dashboard/seller";
    await request(sellerDashboard, "GET", null, undefined, 401);
    await request(sellerDashboard, "GET", buyer, undefined, 403);
    await request(sellerDashboard, "GET", admin, undefined, 403);
    async function checkCounts(status, account = seller) {
      const counts = { Approved: 0, Pending: 0, Rejected: 0, Archived: 0 };
      if (status) counts[status] = 1;
      const result = await request(sellerDashboard + "?sellerId=" + seller.id, "GET", account);
      assert.deepEqual(result.data.products, { total: status ? 1 : 0, counts });
    }
    await checkCounts();
    const analytics = async account => (await request(sellerDashboard + "?sellerId=" + seller.id, "GET", account)).data.analytics;
    const emptyStats = await analytics(seller);
    assert.equal(emptyStats.monthly.length, 6);
    assert.equal(emptyStats.units, 0);
    assert.equal(emptyStats.averageRating, null);
    assert.deepEqual(emptyStats.recentSales, []);
    await request(dashboard, "GET", null, undefined, 401);
    await request(dashboard, "GET", buyer, undefined, 403);
    await request(dashboard, "GET", seller, undefined, 403);
    const overview = async () => (await request(dashboard, "GET", admin)).data;
    const before = await overview();
    assert.equal(before.totalUsers, await users.countDocuments());
    assert.equal(before.roles.Seller, await users.countDocuments({ role: "Seller" }));
    assert.equal(before.pendingApplications, await collections.sellerApplications.countDocuments({ status: "Pending" }));
    assert.equal(before.registrations.length, 6);
    assert.ok(before.registrations.at(-1).count >= 4);
    const category = await categories.findOne({ active: true });
    const root = "/seller/products";
    const fields = {
      categoryId: category._id.toHexString(), name: "Icons", description: "Original icons",
      shortDescription: "A set", tags: "art", software: "Figma", thumbnail: "https://i.ibb.co/test/image.png",
      previews: "https://i.ibb.co/test/image.webp", regular: "9500", discountPrice: "8500",
    };
    await request(root, "GET", null, undefined, 401);
    await request(root, "POST", buyer, multipart(fields, true), 403);
    await request(root, "GET", admin, undefined, 403);
    await request(root, "POST", seller, multipart(fields), 422);
    await request(root, "POST", seller, multipart({ ...fields, status: "Approved" }, true), 422);
    assert.equal(files.size, 0);
    const form = multipart(fields, true);
    form.append("tags", "design");
    const { data } = await request(root, "POST", seller, form, 201);
    const created = await overview();
    await checkCounts("Pending");
    await checkCounts(null, other);
    assert.equal(created.totalProducts, before.totalProducts + 1);
    assert.equal(created.pendingProducts, before.pendingProducts + 1);
    const categoryTotal = stats => stats.categories.find(row => row.name === category.name)?.count ?? 0;
    assert.equal(categoryTotal(created), categoryTotal(before) + 1);
    assert.equal(data.status, "Pending");
    assert.equal(data.revision, 1);
    assert.equal(data.effectivePrice, 8500);
    assert.deepEqual(data.tags, ["art", "design"]);
    assert.equal(data.file.key, undefined);
    const path = root + "/" + data.id;
    const filter = { _id: new ObjectId(data.id), sellerId: seller.id };
    const original = await products.findOne(filter);
    const cartPath = "/cart/" + data.id;
    const savedPath = "/wishlist/" + data.id;
    await request("/wishlist", "GET", null, undefined, 401);
    await request(savedPath, "PUT", seller, undefined, 403);
    await request(savedPath, "PUT", buyer, undefined, 404);
    const compare = "/products/compare?ids=";
    assert.deepEqual((await request(compare + data.id, "GET")).data, []);
    const quote = (body, expected = 200, actor = buyer) => request("/checkout/quote", "POST", actor, body, expected);
    const direct = { productIds: [data.id] };
    await quote(direct, 401, null);
    await quote(direct, 403, seller);
    await quote(direct, 403, admin);
    await quote(direct, 409);
    await quote({ ...direct, total: 1 }, 422);
    await quote({ productIds: [data.id, data.id] }, 422);
    await quote({ fromCart: true }, 409);
    const cart = async () => (await request("/cart", "GET", buyer)).data;
    await request("/cart", "GET", null, undefined, 401);
    await request(cartPath, "PUT", seller, undefined, 403);
    await request("/cart", "GET", admin, undefined, 403);
    await request(cartPath, "PUT", buyer, undefined, 404);
    assert.deepEqual(await cart(), []);
    await users.updateOne({ _id: buyer.id }, { $set: { cartProductIds: [original._id] } });
    assert.deepEqual(await cart(), [{ id: data.id, status: "unavailable", product: null }]);
    await request(cartPath, "DELETE", buyer, undefined, 204);
    assert.ok(files.has(original.file.key));
    assert.ok(original.searchTerms.includes("studio"));
    const list = await request(root + "?status=Pending&pageSize=1", "GET", seller);
    assert.equal(list.meta.total, 1);
    assert.equal(list.data[0].category, category.name);
    assert.equal((await request(root, "GET", other)).meta.total, 0);
    await request(path, "GET", other, undefined, 404);
    await request(path, "PATCH", other, multipart({ revision: 1, name: "Other" }), 404);
    await request(path, "DELETE", other, { revision: 1 }, 404);
    console.log("Verified protected creation, listing, file privacy and cross-Seller restrictions.");

    const adminPath = "/admin/products/" + data.id;
    const publicPath = "/products/" + data.id;
    const bySeller = "?sellerId=" + seller.id.toHexString();
    const publicList = () => request("/products" + bySeller, "GET");
    const storePath = "/creators/" + seller.id.toHexString();
    const profilePath = "/me/seller";
    const storeEdit = { name: "Pixelhouse", description: "Design templates" };
    await request(profilePath, "GET", null, undefined, 401);
    await request(profilePath, "GET", buyer, undefined, 403);
    await request(profilePath, "PATCH", admin, { store: storeEdit }, 403);
    for (const extra of [{ role: "Admin" }, { id: other.id }, { email: "other@example.invalid" }, { phone: "bad" }]) {
      await request(profilePath, "PATCH", seller, { store: storeEdit, ...extra }, 422);
    }
    const initial = (await request(profilePath, "GET", seller)).data;
    const saved = (await request(profilePath, "PATCH", seller, {
      name: "Seller One", phone: "+8801234567890", bio: "Designer", store: storeEdit,
    })).data;
    assert.equal(saved.email, initial.email);
    assert.equal(saved.phone, "+8801234567890");
    assert.equal(saved.bio, "Designer");
    assert.equal((await request(profilePath, "GET", other)).data.store.name, "Test studio");
    const publicStore = (await request(storePath, "GET")).data;
    assert.equal(publicStore.name, storeEdit.name);
    assert.equal(publicStore.phone, undefined);
    assert.equal(publicStore.email, undefined);
    assert.equal(publicStore.bio, undefined);
    const renamed = await products.findOne(filter);
    assert.ok(renamed.searchTerms.includes("pixelhouse") && !renamed.searchTerms.includes("studio"));
    const cleared = (await request(profilePath, "PATCH", seller, {
      name: initial.name, store: initial.store, phone: null, bio: null,
    })).data;
    assert.equal(cleared.phone, undefined);
    assert.equal(cleared.bio, undefined);
    console.log("Verified Seller profile ownership, store search, contact privacy and clearing optional fields.");
    await request("/creators/invalid", "GET", null, undefined, 404);
    await request("/creators/" + buyer.id, "GET", null, undefined, 404);
    await request("/creators/" + admin.id, "GET", null, undefined, 404);
    await request(storePath + "?page=0", "GET", null, undefined, 400);
    const pendingStore = await request(storePath, "GET");
    assert.equal(pendingStore.data.productCount, 0);
    assert.deepEqual(pendingStore.data.products, []);
    const highlights = async () => {
      const { data: home } = await request("/home", "GET");
      assert.ok(home.trending.length <= 4 && home.creators.length <= 5);
      return {
        product: home.trending.find(row => row.id === data.id),
        creator: home.creators.find(row => row.id === seller.id.toHexString()),
      };
    };
    const decide = (body, expected = 200, actor = admin) =>
      request(adminPath + "/status", "PATCH", actor, body, expected);
    const approve = revision => ({ status: "Approved", revision });
    await request(adminPath, "GET", null, undefined, 401);
    await request(adminPath, "GET", buyer, undefined, 403);
    await decide(approve(1), 403, seller);
    await decide({ status: "Rejected", revision: 1, reason: " " }, 422);
    await request(publicPath, "GET", null, undefined, 404);
    assert.equal((await publicList()).meta.total, 0);
    assert.deepEqual(await highlights(), { creator: undefined, product: undefined });
    const pending = await request("/admin/products" + bySeller + "&status=Pending", "GET", admin);
    assert.equal(pending.meta.total, 1);
    assert.equal(pending.data[0].seller, "Test studio");
    const detail = (await request(adminPath, "GET", admin)).data;
    assert.equal(detail.file.version, 1);
    assert.equal(detail.file.key, undefined);
    await decide({ status: "Rejected", revision: 1, reason: "More detail" });
    await checkCounts("Rejected");
    await decide(approve(1), 409);
    await request(publicPath, "GET", null, undefined, 404);
    assert.equal((await request(path, "GET", seller)).data.rejectionReason, "More detail");
    const updated = await request(path, "PATCH", seller, multipart({ revision: 2, description: "Detailed" }));
    assert.equal(updated.data.status, "Pending");
    assert.equal(updated.data.rejectionReason, undefined);
    assert.equal(updated.data.file.version, 1);
    const decisions = await Promise.all([decide(approve(3), [200, 409]), decide(approve(3), [200, 409])]);
    assert.deepEqual(decisions.map(result => result.status).sort(), [200, 409]);
    const visible = (await request(publicPath, "GET")).data;
    const save = () => request(savedPath, "PUT", buyer, undefined, 204);
    await Promise.all([save(), save()]);
    const wishlist = async actor => (await request("/wishlist", "GET", actor)).data;
    const savedItems = await wishlist(buyer);
    assert.equal(savedItems.length, 1);
    assert.equal(savedItems[0].product.id, data.id);
    assert.equal(savedItems[0].product.file, undefined);
    await request(savedPath, "DELETE", buyer, undefined, 204);
    assert.deepEqual(await wishlist(buyer), []);
    await save();
    await request(cartPath, "PUT", buyer, { quantity: 2, price: 1 }, 422);
    const add = () => request(cartPath, "PUT", buyer, undefined, 204);
    const full = Array.from({ length: 200 }, () => new ObjectId());
    await users.updateOne({ _id: buyer.id }, { $set: { cartProductIds: full } });
    await request(cartPath, "PUT", buyer, undefined, 409);
    await users.updateOne({ _id: buyer.id }, { $set: { cartProductIds: [] } });
    await Promise.all([add(), add()]);
    const items = await cart();
    assert.equal(items.length, 1);
    assert.equal(items[0].status, "available");
    assert.equal(items[0].product.effectivePrice, 8500);
    assert.equal(items[0].product.file, undefined);
    const current = (await quote({ fromCart: true })).data;
    assert.deepEqual([current.subtotal, current.discount, current.total], [9500, 1000, 8500]);
    assert.equal(current.lines[0].file, undefined);
    assert.equal((await quote(direct)).data.fingerprint, current.fingerprint);
    await quote({ fromCart: true, fingerprint: current.fingerprint });
    await quote({ ...direct, fingerprint: "0".repeat(64) }, 409);
    const loginSession = await db.collection("session").findOne({ userId: buyer.id, expiresAt: { $gt: new Date() } });
    const actor = { userId: buyer.id, sessionId: loginSession._id };
    const confirmation = { fromCart: true, fingerprint: current.fingerprint, idempotencyKey: pendingKey };
    await assert.rejects(preparePendingOrder(actor, { ...confirmation, fingerprint: "0".repeat(64) }), { code: "QUOTE_CHANGED" });
    await assert.rejects(preparePendingOrder({ ...actor, sessionId: new ObjectId() }, confirmation), { code: "UNAUTHORIZED" });
    const [prepared, replay] = await Promise.all([
      preparePendingOrder(actor, confirmation), preparePendingOrder(actor, confirmation),
    ]);
    assert.deepEqual(replay, prepared);
    assert.equal(await collections.orders.countDocuments({ buyerId: buyer.id, idempotencyKey: pendingKey }), 1);
    await assert.rejects(preparePendingOrder(actor, { ...confirmation, fingerprint: "0".repeat(64) }),
      { status: 409, code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(preparePendingOrder(actor, { ...direct, fingerprint: current.fingerprint, idempotencyKey: pendingKey }),
      { code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(preparePendingOrder(actor, { ...direct, fingerprint: current.fingerprint, idempotencyKey: pendingKey + "-new" }),
      { status: 409, code: "CHECKOUT_IN_PROGRESS" });
    assert.deepEqual(Object.keys(prepared).sort(), ["orderId", "status"]);
    const pendingFilter = { _id: new ObjectId(prepared.orderId), buyerId: buyer.id };
    const snapshot = await collections.orders.findOne(pendingFilter);
    const receiptPath = "/orders/" + prepared.orderId;
    await request(receiptPath + "/downloads/" + data.id, "GET", buyer, undefined, 403);
    const outsider = await account("Buyer");
    assert.deepEqual(await wishlist(outsider), []);
    await request(receiptPath, "GET", null, undefined, 401);
    await request(receiptPath, "GET", seller, undefined, 403);
    const receipt = (await request(receiptPath, "GET", buyer)).data;
    assert.deepEqual(receipt, {
      createdAt: snapshot.createdAt.toISOString(),
      transaction: { reference: snapshot.payment.tranId, gateway: "Stripe", subtotal: 9500, discount: 1000 },
      orderId: prepared.orderId, status: "Pending", paymentStatus: "Pending", paidAt: null,
      canResume: false, total: 8500, items: [{ title: visible.name, productId: data.id, amount: 8500 }],
    });
    assert.equal(snapshot.payment.gateway, "Stripe");
    assert.equal(snapshot.status, "Pending");
    assert.equal(snapshot.payment.status, "Pending");
    assert.equal(snapshot.payment.checkoutSessionId, undefined);
    assert.equal(snapshot.paidAt, undefined);
    assert.equal(snapshot.items[0].privateKey, original.file.key);
    assert.ok(snapshot.items[0].sellerId.equals(seller.id));
    assert.equal(snapshot.items[0].title, visible.name);
    assert.equal(snapshot.items[0].paidAmount.toNumber(), 8500);
    assert.equal(snapshot.items[0].commission.toNumber(), 850);
    assert.equal(snapshot.items[0].net.toNumber(), 7650);
    assert.equal((await cart())[0].status, "available");
    console.log("Verified private pending Stripe snapshots, stale quotes and expired sessions.");
    await request(cartPath, "DELETE", buyer, undefined, 204);
    assert.deepEqual(await preparePendingOrder(actor, confirmation), prepared);
    assert.deepEqual(await collections.orders.findOne(pendingFilter), snapshot);
    if (process.env.VERIFY_STRIPE_TEST === "1") {
      const { default: Stripe } = await import("stripe");
      assert.ok(process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_"));
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
      const init = () => request("/payments/init", "POST", buyer, confirmation);
      try {
        const first = await init();
        assert.equal(first.data.orderId, prepared.orderId);
        assert.ok(first.data.url.startsWith("https://checkout.stripe.com/"));
        assert.ok((await init()).data.url === first.data.url);
        const body = { orderId: prepared.orderId };
        await request(receiptPath, "GET", outsider, undefined, 404);
        await request("/payments/reconcile", "POST", outsider, body, 404);
        await request("/payments/reconcile", "POST", buyer, { ...body, status: "Paid" }, 422);
        await request("/payments/reconcile", "POST", buyer, body, 204);
        assert.equal((await request(receiptPath, "GET", buyer)).data.canResume, true);
        await request(receiptPath + "/resume", "POST", outsider, {}, 404);
        assert.ok((await request(receiptPath + "/resume", "POST", buyer, {})).data.url === first.data.url);
        assert.equal((await collections.orders.findOne(pendingFilter)).status, "Pending");
      } finally {
        const saved = await collections.orders.findOne(pendingFilter);
        if (saved.payment.checkoutSessionId) await stripe.checkout.sessions.expire(saved.payment.checkoutSessionId);
      }
      await request("/payments/init", "POST", buyer, confirmation, 409);
      const saved = await collections.orders.findOne(pendingFilter);
      const secret = "whsec_" + randomBytes(32).toString("hex");
      process.env.STRIPE_WEBHOOK_SECRET = secret;
      const payload = JSON.stringify({
        id: "evt_" + randomBytes(12).toString("hex"), type: "checkout.session.expired", livemode: false,
        data: { object: { object: "checkout.session", id: saved.payment.checkoutSessionId, livemode: false } },
      });
      const send = () => fetch(base + "/payments/webhook", {
        method: "POST", body: payload, headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": Stripe.webhooks.generateTestHeaderString({ payload, secret }),
        },
      });
      assert.equal((await send()).status, 204);
      assert.equal((await send()).status, 204);
      const expired = await collections.orders.findOne(pendingFilter);
      assert.equal(expired.status, "Cancelled");
      assert.equal((await request(receiptPath, "GET", buyer)).data.status, "Cancelled");
      await request(receiptPath + "/resume", "POST", buyer, {}, 404);
      assert.equal(expired.payment.status, "Cancelled");
      assert.equal(expired.payment.processedEventIds.length, 1);
      assert.equal((await init()).data.status, "Cancelled");
      console.log("Verified Checkout replay, owner-only recheck and signed expiration replay.");
    }
    await assert.rejects(preparePendingOrder({ ...actor, sessionId: new ObjectId() }, confirmation), { code: "UNAUTHORIZED" });
    await request(cartPath, "DELETE", buyer, undefined, 204);
    assert.deepEqual(await cart(), []);
    await add();
    assert.equal(visible.effectivePrice, 8500);
    assert.equal(visible.seller, "Test studio");
    assert.deepEqual(Object.keys(visible.file).sort(), ["bytes", "type"]);
    for (const key of ["reviewedBy", "reviewedAt", "revision", "rejectionReason", "searchTerms", "email"]) {
      assert.equal(key in visible, false);
    }
    assert.equal((await publicList()).meta.total, 1);
    const search = async query => (await request("/products" + bySeller + "&" + query, "GET")).meta.total;
    assert.equal(await search("q=ICONS+design&category=" + category.slug), 1);
    const combined = "q=icons+design+figma+studio+detailed+set+zip&minPrice=8500&maxPrice=8500&fileType=zip&category=" + category.slug;
    assert.equal(await search(combined), 1);
    assert.equal(await search("minPrice=8501"), 0);
    assert.equal(await search("maxPrice=8499"), 0);
    assert.equal(await search(combined + "&rating=1"), 0);
    await products.updateOne(filter, { $set: { ratingCount: 2, averageRating: 4.5 } });
    assert.equal(await search(combined + "&rating=4.5"), 1);
    assert.equal(await search(combined + "&rating=5"), 0);
    await products.updateOne(filter, { $set: { ratingCount: 0 }, $unset: { averageRating: "" } });
    await request("/products?minPrice=100&maxPrice=99", "GET", null, undefined, 400);
    await request("/products?fileType=pdf", "GET", null, undefined, 400);
    assert.equal(await search("q=icons+unrelated"), 0);
    assert.equal(await search("category=missing-category"), 0);
    assert.equal(await search("sort=best"), 0);
    await request("/products?sort=unsupported", "GET", null, undefined, 400);
    await request("/products?sort=priceAsc&pageSize=51", "GET", null, undefined, 400);
    // Keep identical sort keys on two listings and reverse the regular vs discounted prices.
    const sample = await products.findOne(filter);
    await verifySettlement(collections, snapshot, sample, other.id);
    const variants = [7200, 7200, 9000].map((price, index) => ({
      ...sample, _id: new ObjectId(), regular: Long.fromNumber(index === 2 ? 9500 : 12000),
      effectivePrice: Long.fromNumber(price), discountPrice: Long.fromNumber(price),
      publishedAt: new Date(index === 2 ? "2024-02-01" : "2024-01-01"),
      totalSales: index === 2 ? 2 : 5,
    }));
    variants.push({ ...variants[0], _id: new ObjectId(), status: "Archived", archivedAt: new Date() });
    const ids = variants.map(product => product._id);
    const [firstId, secondId, thirdId] = ids.map(id => id.toHexString());
    const sorted = async sort => {
      const url = "/products" + bySeller + "&q=icons&fileType=zip&onSale=true&category=" + category.slug + "&sort=" + sort;
      const one = await request(url + "&pageSize=2", "GET");
      const two = await request(url + "&pageSize=2&page=2", "GET");
      const beyond = await request(url + "&pageSize=2&page=3", "GET");
      const total = sort === "best" ? 3 : 4;
      for (const [index, response] of [one, two, beyond].entries()) {
        assert.deepEqual(response.meta, { total, page: index + 1, pageSize: 2, totalPages: 2 });
      }
      assert.equal(one.data.length, 2);
      assert.deepEqual(beyond.data, []);
      return [...one.data, ...two.data].map(item => item.id);
    };
    try {
      await products.insertMany(variants);
      const selection = [thirdId, firstId, secondId];
      const comparison = (await request(compare + selection.join(","), "GET")).data;
      assert.deepEqual(comparison.map(row => row.id), selection);
      assert.equal(comparison[0].format, visible.file.type);
      assert.equal(comparison[0].effectivePrice, 9000);
      assert.equal(comparison[0].category, visible.category);
      assert.equal(comparison[0].ratingCount, 0);
      assert.doesNotMatch(JSON.stringify(comparison), /privateKey|products\/|email|previews/);
      assert.deepEqual((await request(compare + ids[3], "GET")).data, []);
      for (const value of ["", "invalid", firstId + "," + firstId, ids.join(",")]) {
        await request(compare + value, "GET", null, undefined, 400);
      }
      console.log("Verified private wishlist, duplicate saves, removal, comparison limits and public visibility.");
      await verifyCheckoutRaces(collections.orders, actor, quote, firstId, secondId, thirdId);
      await measureCatalog(products, {}, "recent");
      await measureCatalog(products, { searchTerms: { $all: ["icons"] } }, "recent");
      await measureCatalog(products, { categoryId: category._id, effectivePrice: { $gte: Long.fromNumber(7000) } }, "priceAsc");
      await measureCatalog(products, { totalSales: { $gt: 0 } }, "best");
      assert.deepEqual(await sorted("priceAsc"), [firstId, secondId, data.id, thirdId]);
      assert.deepEqual(await sorted("priceDesc"), [thirdId, data.id, secondId, firstId]);
      assert.deepEqual(await sorted("recent"), [data.id, thirdId, secondId, firstId]);
      assert.deepEqual(await sorted("best"), [secondId, firstId, thirdId]);
    } finally {
      await products.deleteMany({ sellerId: seller.id, _id: { $in: ids } });
    }
    assert.equal(await search("onSale=true"), 1);
    assert.equal((await request("/products" + bySeller + "&onSale=false", "GET")).meta.total, 0);
    const categoryCount = async () => {
      const response = await request("/categories", "GET");
      return response.data.find(row => row.id === fields.categoryId).productCount;
    };
    const beforeBlock = await categoryCount();
    const approved = await highlights();
    assert.equal(approved.product, undefined);
    assert.equal(approved.creator.productCount, 1);
    assert.equal(approved.creator.name, "Test studio");
    assert.equal(approved.creator.email, undefined);
    const store = await request(storePath + "?pageSize=1&sellerId=" + other.id, "GET");
    assert.deepEqual(Object.keys(store.data).sort(), ["description", "id", "image", "name", "productCount", "products"]);
    assert.equal(store.data.name, "Test studio");
    assert.equal(store.data.description, "Test listing");
    assert.equal(store.data.productCount, 1);
    assert.equal(store.data.products[0].id, data.id);
    assert.equal(store.data.products[0].file, undefined);
    const secondPage = await request(storePath + "?page=2&pageSize=1", "GET");
    assert.equal(secondPage.meta.total, 1);
    assert.deepEqual(secondPage.data.products, []);
    await users.updateOne({ _id: seller.id }, { $set: { status: "Blocked" } });
    await request(storePath, "GET", null, undefined, 404);
    await request(publicPath, "GET", null, undefined, 404);
    assert.equal((await publicList()).meta.total, 0);
    assert.equal(await categoryCount(), beforeBlock - 1);
    assert.equal((await highlights()).creator, undefined);
    await users.updateOne({ _id: seller.id }, { $set: { status: "Active" } });
    assert.equal(await categoryCount(), beforeBlock);
    console.log("Verified Admin review, rejection feedback, concurrent approval and public projections.");

    // Keep a temporary paid snapshot of version 1 through replacement and deletion.
    const reviewPath = publicPath + "/reviews";
    const feedback = { rating: 4, comment: "Clear instructions" };
    await request(reviewPath, "POST", buyer, feedback, 403);
    await request(reviewPath, "POST", seller, feedback, 403);
    await request(reviewPath, "POST", null, feedback, 401);
    await request("/reviews/me", "GET", null, undefined, 401);
    const now = new Date();
    const total = Long.fromNumber(8500);
    await collections.orders.insertOne({
      _id: orderId, buyerId: buyer.id, buyerEmailSnapshot: "fixture@example.invalid",
      status: "Completed", currency: "BDT", createdAt: now, updatedAt: now, paidAt: now,
      subtotal: original.regular, discount: Long.fromNumber(1000), total,
      idempotencyKey: orderId.toHexString(), requestFingerprint: orderId.toHexString(), events: [],
      items: [{
        productId: original._id, sellerId: seller.id, title: original.title, quantity: 1,
        privateKey: original.file.key, fileVersion: 1, regular: original.regular, discount: Long.fromNumber(1000),
        paidAmount: total, commission: Long.fromNumber(850), net: Long.fromNumber(7650),
      }],
      payment: {
        gateway: "SSLCommerz", tranId: orderId.toHexString(), valId: orderId.toHexString(),
        status: "Paid", validatedAmount: total, validatedCurrency: "BDT", validatedAt: now,
        validationStatus: "VALID", risk: "0",
      },
    });
    const paid = await highlights();
    assert.equal((await request("/orders/" + orderId, "GET", buyer)).data.paymentStatus, "Paid");
    assert.equal((await cart())[0].status, "owned");
    await quote(direct, 409);
    await quote({ fromCart: true }, 409);
    console.log("Verified protected checkout quotes, correct discounts, stale quotes and license checks.");
    await request(cartPath, "PUT", buyer, undefined, 409);
    await request(cartPath, "DELETE", buyer, undefined, 204);
    console.log("Verified cart access, concurrent adds, current pricing, removal and owned licenses.");
    assert.equal(paid.product.id, data.id);
    assert.equal(paid.product.seller, "Test studio");
    assert.equal(paid.product.effectivePrice, 8500);
    assert.equal(paid.product.regular, 9500);
    assert.equal(paid.product.ratingCount, 0);
    assert.equal(paid.product.file, undefined);
    const findReview = async () => {
      const { data } = await request("/home", "GET");
      assert.ok(data.reviews.length <= 4);
      return data.reviews.find(row => row.id === reviewId.toHexString());
    };
    const review = { _id: reviewId };
    await collections.reviews.insertOne({
      ...review, orderId, buyerId: other.id, productId: original._id,
      rating: 4, comment: "Clear instructions", status: "Visible", createdAt: new Date(), updatedAt: new Date(),
    });
    assert.equal(await findReview(), undefined);
    await collections.reviews.updateOne(review, { $set: { buyerId: buyer.id } });
    assert.deepEqual(await findReview(), {
      id: reviewId.toHexString(), reviewer: "Temporary member", product: paid.product.name,
      rating: 4, comment: "Clear instructions",
    });
    await collections.reviews.updateOne(review, { $set: { status: "Deleted", deletedAt: new Date() } });
    assert.equal(await findReview(), undefined);
    for (const invalid of [{ rating: 6 }, { rating: 1.5 }, { comment: " " }, { comment: "x".repeat(1001) }, { buyerId: buyer.id }]) {
      await request(reviewPath, "POST", buyer, { ...feedback, ...invalid }, 422);
    }
    const submissions = await Promise.all([1, 2].map(() => request(reviewPath, "POST", buyer, feedback, [201, 409])));
    assert.deepEqual(submissions.map(value => value.status).sort(), [201, 409]);
    const edit = "/reviews/" + reviewId;
    const mine = await request("/reviews/me?productId=" + data.id, "GET", buyer);
    assert.equal(mine.data[0].id, String(reviewId));
    assert.equal((await request("/reviews/me", "GET", outsider)).meta.total, 0);
    await request(edit, "PATCH", outsider, feedback, 404);
    await request(edit, "DELETE", outsider, undefined, 404);
    await request(edit, "PATCH", seller, feedback, 403);
    await request(edit, "PATCH", buyer, { rating: 5 });
    assert.equal((await findReview()).comment, "Clear instructions");
    await request(edit, "PATCH", buyer, { comment: "Updated review" });
    assert.equal((await findReview()).comment, "Updated review");
    const published = (await request(reviewPath, "GET")).data;
    assert.deepEqual(published, [await findReview()]);
    assert.equal((await products.findOne(filter)).averageRating, 5);
    const extraId = new ObjectId();
    const originalOrder = await collections.orders.findOne({ _id: orderId });
    try {
      await collections.orders.insertOne({
        ...originalOrder, _id: extraId, buyerId: outsider.id,
        payment: { ...originalOrder.payment, tranId: String(extraId), valId: String(extraId) },
      });
      const secondReview = await request(reviewPath, "POST", outsider, { ...feedback, rating: 2 }, 201);
      assert.equal((await products.findOne(filter)).averageRating, 3.5);
      const metrics = await analytics(seller);
      assert.equal(metrics.averageRating, 3.5);
      assert.equal(metrics.reviewCount, 2);
      assert.equal(metrics.recentReviews.length, 2);
      assert.equal(metrics.bestSellers[0].units, 2);
      assert.equal(metrics.bestSellers[0].averageRating, 3.5);
      assert.equal(metrics.gross, 17000);
      assert.equal(metrics.net, 15300);
      assert.equal(metrics.commission, 1700);
      assert.deepEqual(await analytics(other), emptyStats);
      assert.equal((await products.findOne(filter)).ratingCount, 2);
      await request("/reviews/" + secondReview.data.id, "DELETE", outsider, undefined, 204);
    } finally {
      await collections.reviews.deleteMany({ orderId: extraId });
      await collections.orders.deleteOne({ _id: extraId });
    }
    await request(edit, "DELETE", buyer, undefined, 204);
    const unrated = await products.findOne(filter);
    assert.equal(unrated.ratingCount, 0);
    assert.equal(unrated.averageRating, undefined);
    assert.equal((await analytics(seller)).reviewCount, 0);
    assert.equal((await request(reviewPath, "GET")).meta.total, 0);
    await collections.reviews.updateOne(review, {
      $set: { status: "Moderated", moderatedBy: admin.id, moderatedAt: new Date(), moderationReason: "Test" },
      $unset: { deletedAt: "" },
    });
    await request(reviewPath, "POST", buyer, feedback, 403);
    await collections.reviews.deleteOne(review);
    const newReview = await request(reviewPath, "POST", buyer, feedback, 201);
    reviewId = new ObjectId(newReview.data.id);
    console.log("Verified purchase-only reviews, concurrent duplicates, moderation, ownership, deletion and rating averages.");
    await request("/creators?page=0", "GET", null, undefined, 400);
    const expanded = await request("/creators?sort=products", "GET");
    assert.equal(expanded.meta.pageSize, 20);
    assert.ok(expanded.data.some(row => row.id === seller.id.toHexString()));
    await products.updateOne(filter, { $set: { totalSales: 1 } });
    assert.equal(await search("sort=best"), 1);
    await request(path, "PATCH", seller, multipart({ revision: 4, name: "Icons" }), 409);
    const race = await Promise.all(["Version A", "Version B"].map(name =>
      request(path, "PATCH", seller, multipart({ revision: 4, name, discountPrice: "" }, true), [200, 409])));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    const next = await products.findOne(filter);
    const expectedStatus = process.env.VERIFY_STRIPE_TEST === "1" ? "Cancelled" : "Pending";
    assert.deepEqual(await preparePendingOrder(actor, confirmation), { ...prepared, status: expectedStatus });
    assert.deepEqual((await collections.orders.findOne(pendingFilter)).items, snapshot.items);
    assert.equal(next.status, "Pending");
    assert.deepEqual(await wishlist(buyer), [{ id: data.id, product: null }]);
    assert.equal((await request(reviewPath, "GET")).meta.total, 0);
    assert.equal(await findReview(), undefined);
    assert.equal(next.revision, 5);
    assert.equal(next.totalSales, 1);
    assert.equal(next.publishedAt, undefined);
    assert.equal(next.reviewedBy, undefined);
    assert.equal(next.file.version, 2);
    assert.equal(next.effectivePrice.toNumber(), 9500);
    assert.ok(files.has(original.file.key) && files.has(next.file.key));
    assert.equal(files.size, 2);
    await request(publicPath, "GET", null, undefined, 404);
    await decide(approve(5));
    await checkCounts("Approved");
    await decide({ status: "Archived", revision: 6 });
    await checkCounts("Archived");
    assert.equal((await request(storePath, "GET")).data.productCount, 0);
    assert.deepEqual(await highlights(), { creator: undefined, product: undefined });
    await request(publicPath, "GET", null, undefined, 404);
    await request(path, "PATCH", seller, multipart({ revision: 7, name: "Edited" }), 409);
    assert.equal((await request(root + "?status=Archived", "GET", seller)).meta.total, 1);
    await users.updateOne({ _id: other.id }, { $set: { wishlistProductIds: [original._id], cartProductIds: [original._id] } });
    await request(adminPath, "DELETE", admin, { revision: 6 }, 409);
    await request(adminPath, "DELETE", admin, { revision: 7 }, 204);
    await request(adminPath, "GET", admin, undefined, 404);
    await request(path, "GET", seller, undefined, 404);
    await request(publicPath, "GET", null, undefined, 404);
    assert.equal((await publicList()).meta.total, 0);
    assert.ok((await products.findOne(filter)).deletedAt);
    const removed = await overview();
    await checkCounts();
    console.log("Verified Seller dashboard role, ownership and status counts through deletion.");
    assert.equal(removed.totalProducts, before.totalProducts);
    assert.equal((await analytics(seller)).units, 1);
    console.log("Verified Seller analytics, private sales, review recalculation and historical earnings.");
    assert.equal(removed.pendingProducts, before.pendingProducts);
    const accountAfter = await users.findOne({ _id: other.id });
    assert.deepEqual(accountAfter.cartProductIds, []);
    assert.deepEqual(accountAfter.wishlistProductIds, []);
    assert.deepEqual(await wishlist(buyer), []);
    const purchase = await collections.orders.findOne({ _id: orderId });
    assert.equal(purchase.items[0].privateKey, original.file.key);
    assert.equal(purchase.items[0].fileVersion, 1);
    const downloadPath = "/orders/" + orderId + "/downloads/" + data.id;
    await request(downloadPath, "GET", null, undefined, 401);
    await request(downloadPath, "GET", seller, undefined, 403);
    await request(downloadPath, "GET", outsider, undefined, 403);
    await request(downloadPath + "?key=untrusted", "GET", buyer, undefined, 400);
    await request("/orders/" + orderId + "/downloads/" + new ObjectId(), "GET", buyer, undefined, 403);
    await users.updateOne({ _id: buyer.id }, { $set: { status: "Blocked" } });
    await request(downloadPath, "GET", buyer, undefined, 403);
    await users.updateOne({ _id: buyer.id }, { $set: { status: "Active" } });
    assert.equal((await collections.orders.findOne({ _id: orderId })).items[0].lastAccessedAt, undefined);
    console.log("Verified guest, role, blocked, unpaid, foreign order and wrong product download denial.");

    // Opt in only for a harmless test ZIP at this run's newly generated, non-overwriting key.
    if (process.env.VERIFY_PRIVATE_DOWNLOAD === "1") {
      assert.equal(db.databaseName, "nexora_test");
      const storage = await privateStorage();
      await storage.put(original.file.key, zip);
      try {
        const response = await fetch(base + downloadPath, {
          headers: { origin: env.siteOrigin, authorization: "Bearer " + buyer.token },
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("cache-control"), /private, no-store/);
        const result = (await response.json()).data;
        assert.deepEqual(Object.keys(result), ["url"]);
        assert.ok(new URL(result.url).pathname.endsWith("/" + original.file.key));
        const transfer = await fetch(result.url, { redirect: "error", headers: { Origin: env.siteOrigin } });
        assert.equal(transfer.status, 200);
        assert.ok(Buffer.from(await transfer.arrayBuffer()).equals(zip));
        const accessed = await collections.orders.findOne({ _id: orderId });
        assert.ok(accessed.items[0].lastAccessedAt instanceof Date);
        assert.equal(accessed.items[0].lastDownloadedAt, undefined);
        assert.ok(!JSON.stringify(accessed).includes(result.url));
        console.log("Verified original purchased ZIP bytes from private Supabase after replacement and deletion.");
      } finally {
        await storage.remove(original.file.key);
      }
    }
    assert.equal(files.size, 2);
    const second = await request(root, "POST", seller, multipart(fields, true), 201);
    await request(root + "/" + second.data.id, "DELETE", seller, { revision: 2 }, 409);
    await request(root + "/" + second.data.id, "DELETE", seller, { revision: 1 }, 204);
    console.log("Verified re-review, competing edits, archive, deletion and preserved purchased versions.");
  } finally {
    server.close();
    await collections.reviews.deleteMany({ orderId });
    await collections.orders.deleteOne({ _id: orderId, "payment.tranId": orderId.toHexString() });
    await collections.orders.deleteOne({ idempotencyKey: pendingKey, "payment.gateway": "Stripe" });
    for (const user of await users.find({ email: { $in: emails } }).toArray()) {
      await products.deleteMany({ sellerId: user._id });
      await db.collection("session").deleteMany({ userId: user._id });
      await db.collection("account").deleteMany({ userId: user._id });
      await users.deleteOne({ _id: user._id, email: user.email });
    }
  }
});

async function verifyCheckoutRaces(orders, actor, quote, firstId, secondId, thirdId) {
  const keys = Array.from({ length: 3 }, () => new ObjectId().toHexString());
  const filter = { buyerId: actor.userId, idempotencyKey: { $in: keys } };
  async function selection(productIds, idempotencyKey) {
    const { data } = await quote({ productIds });
    return { productIds, idempotencyKey, fingerprint: data.fingerprint };
  }
  try {
    const left = await selection([firstId, secondId], keys[0]);
    const right = await selection([secondId, thirdId], keys[1]);
    const results = await Promise.allSettled([
      preparePendingOrder(actor, left), preparePendingOrder(actor, right),
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.find(result => result.status === "rejected").reason.code, "CHECKOUT_IN_PROGRESS");
    assert.equal(await orders.countDocuments(filter), 1);
    const winner = results[0].status === "fulfilled" ? left : right;
    const loser = winner === left ? right : left;
    const stored = await orders.findOne(filter);
    const reversed = { ...winner, productIds: [...winner.productIds].reverse() };
    assert.equal((await preparePendingOrder(actor, reversed)).orderId, stored._id.toHexString());
    await assert.rejects(preparePendingOrder(actor, { ...winner, productIds: loser.productIds }),
      { code: "IDEMPOTENCY_CONFLICT" });
    await orders.updateOne(filter, { $set: { status: "On hold", "payment.status": "Review" } });
    await assert.rejects(preparePendingOrder(actor, loser), { code: "CHECKOUT_IN_PROGRESS" });
    assert.equal((await preparePendingOrder(actor, winner)).status, "On hold");
    await orders.updateOne(filter, { $set: { status: "Cancelled", "payment.status": "Cancelled" } });
    assert.equal((await preparePendingOrder(actor, winner)).status, "Cancelled");
    const retry = await preparePendingOrder(actor, { ...winner, idempotencyKey: keys[2] });
    const replacement = await orders.findOne({ ...filter, _id: new ObjectId(retry.orderId) });
    assert.notEqual(replacement.payment.tranId, stored.payment.tranId);
    console.log("Verified concurrent checkout exclusion, replay, review holds and fresh retries after cancellation.");
  } finally {
    await orders.deleteMany(filter);
  }
}
