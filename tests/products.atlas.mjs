import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { env } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";
import { sellerProductRoutes } from "../src/modules/products/products.routes.ts";
import { errorHandler } from "../src/middleware/errorHandler.ts";
import { checkOrigin } from "../src/middleware/checkOrigin.ts";

// One harmless hello.txt archive. All uploaded objects stay in this process.
const zip = Buffer.from("UEsDBBQAAAAIALaxk10RLPlRCwAAAAkAAAAJAAAAaGVsbG8udHh0C0ktLlFISSxJBABQSwECFAAUAAAACAC2sZNdESz5UQsAAAAJAAAACQAAAAAAAAAAAAAAAAAAAAAAaGVsbG8udHh0UEsFBgAAAAABAAEANwAAADIAAAAAAA==", "base64");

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
    const category = await categories.findOne({ active: true });
    const root = "/seller/products";
    const fields = {
      categoryId: category._id.toHexString(), name: "Icons", description: "Original icons",
      shortDescription: "A set", tags: "art", thumbnail: "https://i.ibb.co/test/image.png",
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
    assert.equal(data.status, "Pending");
    assert.equal(data.revision, 1);
    assert.equal(data.effectivePrice, 8500);
    assert.deepEqual(data.tags, ["art", "design"]);
    assert.equal(data.file.key, undefined);
    const path = root + "/" + data.id;
    const filter = { _id: new ObjectId(data.id), sellerId: seller.id };
    const original = await products.findOne(filter);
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

    // Simulate moderation only on the temporary listing. Admin APIs belong to 07.05.
    const audit = { reviewedBy: admin.id, reviewedAt: new Date() };
    await products.updateOne(filter, { $set: { ...audit, status: "Rejected", rejectionReason: "More detail" } });
    assert.equal((await request(path, "GET", seller)).data.rejectionReason, "More detail");
    const updated = await request(path, "PATCH", seller, multipart({ revision: 1, description: "Detailed" }));
    assert.equal(updated.data.status, "Pending");
    assert.equal(updated.data.rejectionReason, undefined);
    assert.equal(updated.data.file.version, 1);
    await products.updateOne(filter, { $set: { ...audit, status: "Approved", publishedAt: new Date(), totalSales: 2 } });
    await request(path, "PATCH", seller, multipart({ revision: 2, name: "Icons" }), 409);
    const race = await Promise.all(["Version A", "Version B"].map(name =>
      request(path, "PATCH", seller, multipart({ revision: 2, name, discountPrice: "" }, true), [200, 409])));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    const next = await products.findOne(filter);
    assert.equal(next.status, "Pending");
    assert.equal(next.revision, 3);
    assert.equal(next.totalSales, 2);
    assert.equal(next.publishedAt, undefined);
    assert.equal(next.reviewedBy, undefined);
    assert.equal(next.file.version, 2);
    assert.equal(next.effectivePrice.toNumber(), 9500);
    assert.ok(files.has(original.file.key) && files.has(next.file.key));
    assert.equal(files.size, 2);
    await request(path, "DELETE", seller, { revision: 2 }, 409);
    await request(path, "DELETE", seller, { revision: 3 }, 204);
    await request(path, "PATCH", seller, multipart({ revision: 4, name: "Edited" }), 409);
    assert.equal((await request(root + "?status=Archived", "GET", seller)).meta.total, 1);
    assert.equal(files.size, 2);
    console.log("Verified re-review, competing edits, retained versions, invalid revisions and archive.");
  } finally {
    server.close();
    for (const user of await users.find({ email: { $in: emails } }).toArray()) {
      await products.deleteMany({ sellerId: user._id });
      await db.collection("session").deleteMany({ userId: user._id });
      await db.collection("account").deleteMany({ userId: user._id });
      await users.deleteOne({ _id: user._id, email: user.email });
    }
  }
});
