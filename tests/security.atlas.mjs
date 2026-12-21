import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { env } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";

await runCommand(async ({ db, collections }) => {
  const { users, sellerApplications } = collections;
  if (await users.countDocuments({ role: "Admin" })) {
    console.error("Use an isolated development database without existing Admins for this race test.");
    throw new Error("Admin already exists");
  }
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const emails = [];
  const applicationId = new ObjectId();

  async function request(path, method, body, auth = {}, expected = 200) {
    const headers = { origin: env.siteOrigin, "content-type": "application/json" };
    if (auth.cookie) headers.cookie = auth.cookie;
    if (auth.token) headers.authorization = "Bearer " + auth.token;
    const response = await fetch(base + path, { method, headers, body: JSON.stringify(body) });
    if (![expected].flat().includes(response.status)) {
      console.error(path.replace(/[0-9a-f]{24}/g, ":id"), response.status);
      throw new Error("Unexpected status");
    }
    return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie() };
  }

  async function login(person) {
    const result = await request("/auth/sign-in/email", "POST", person.credentials);
    const cookie = result.cookies.find(c => c.includes("session_token=")).split(";")[0];
    const { body } = await request("/auth/token", "GET", undefined, { cookie });
    return { ...person, cookie, token: body.token };
  }

  async function fixture(admin) {
    const credentials = { email: new ObjectId().toHexString() + "@example.invalid", password: "Ab" + randomBytes(24).toString("hex") };
    emails.push(credentials.email);
    const { body } = await request("/auth/sign-up/email", "POST", {
      ...credentials, image: "https://example.invalid/avatar", name: "Temporary member",
    });
    const id = new ObjectId(body.user.id);
    if (admin) {
      // Only the randomly generated fixture can receive this test role.
      await users.updateOne({ _id: id, email: credentials.email }, { $set: { role: "Admin" } });
    }
    return login({ id, credentials });
  }

  try {
    const a = await fixture(true);
    const b = await fixture(true);
    const buyer = await fixture(false);
    const adminPath = "/admin/users/" + buyer.id;
    await request("/admin/users", "GET", undefined, {}, 401);
    await request("/admin/users", "GET", undefined, buyer, 403);
    await request(adminPath, "GET", undefined, buyer, 403);
    await request("/admin/users/bad", "GET", undefined, a, 400);
    await request("/admin/users/" + new ObjectId(), "GET", undefined, a, 404);
    const search = "/admin/users?role=Buyer&status=Active&pageSize=1&q=" + encodeURIComponent(buyer.credentials.email);
    const list = (await request(search, "GET", undefined, a)).body;
    assert.deepEqual(list.meta, { page: 1, pageSize: 1, total: 1, totalPages: 1 });
    assert.deepEqual(Object.keys(list.data[0]).sort(), ["createdAt", "email", "id", "image", "name", "role", "status"]);
    assert.equal(list.data[0].image, "https://example.invalid/avatar");
    assert.equal(list.data[0].id, buyer.id.toHexString());
    const detail = (await request(adminPath, "GET", undefined, a)).body.data;
    assert.equal(detail.sellerEligible, false);
    assert.equal(detail.id, list.data[0].id);
    assert.equal(detail.image, list.data[0].image);
    // Simulate an account without a photo. Profile edits only accept HTTPS URLs.
    await users.updateOne({ _id: buyer.id, email: buyer.credentials.email }, { $unset: { image: "" } });
    assert.equal((await request("/me", "GET", undefined, buyer)).body.data.image, null);
    assert.equal((await request(adminPath, "GET", undefined, a)).body.data.image, null);
    assert.equal(detail.cartProductIds, undefined);
    await request("/me", "PATCH", { role: "Admin" }, buyer, 422);
    await request("/me", "PATCH", { status: "Blocked" }, buyer, 422);
    await request("/me", "PATCH", { email: "changed@example.invalid" }, buyer, 422);
    await request("/me", "PATCH", { phone: "not a number" }, buyer, 422);
    await request("/me", "PATCH", { image: "http://example.invalid/photo" }, buyer, 422);
    await request("/me", "PATCH", { userId: a.id.toHexString(), name: "Wrong" }, buyer, 422);
    const edits = { name: "Updated", bio: "Test", phone: "+8801234567890", image: "https://example.invalid/photo" };
    await request("/me", "PATCH", edits, buyer);
    const account = async () => (await request("/dashboard/buyer", "GET", undefined, buyer)).body.data;
    const updated = await account();
    for (const [key, value] of Object.entries(edits)) assert.equal(updated[key], value);
    assert.equal(updated.email, buyer.credentials.email);
    await request("/me", "PATCH", { phone: null, bio: null }, buyer);
    const cleared = await account();
    assert.equal(cleared.phone, null);
    assert.equal(cleared.bio, null);
    assert.equal(cleared.image, edits.image);
    console.log("Verified Buyer profile updates, optional field clearing and protected fields.");
    assert.equal((await users.findOne({ _id: a.id })).name, "Temporary member");
    assert.equal((await users.findOne({ _id: buyer.id })).name, "Updated");
    await request("/me", "GET", undefined, { cookie: a.cookie, token: buyer.token }, 401);
    await request(adminPath + "/role", "PATCH", { role: "Admin" }, buyer, 403);
    await request(adminPath + "/role", "PATCH", { role: "Seller" }, a, 409);
    await request(adminPath + "/status", "PATCH", { status: "Blocked" }, a);
    assert.equal(await db.collection("session").countDocuments({ userId: buyer.id }), 0);
    await request("/me", "GET", undefined, buyer, 401);
    await request(adminPath + "/status", "PATCH", { status: "Active" }, a);
    await request("/me", "GET", undefined, buyer, 401);
    console.log("Verified ownership, session mismatch, blocking and revocation.");

    const restored = await login(buyer);
    const now = new Date();
    await sellerApplications.insertOne({
      _id: applicationId, buyerId: buyer.id, status: "Approved", storeName: "Fixture", description: "Test",
      contact: buyer.credentials.email, reviewedBy: a.id, reviewedAt: now, createdAt: now, updatedAt: now,
    });
    await users.updateOne({ _id: buyer.id }, { $set: { store: { name: "Fixture", description: "Test" } } });
    await request(adminPath + "/role", "PATCH", { role: "Seller" }, a);
    assert.equal((await request(adminPath, "GET", undefined, a)).body.data.sellerEligible, true);
    await request("/me", "GET", undefined, restored, 401);
    const seller = await login(buyer);
    assert.equal((await request("/me", "GET", undefined, seller)).body.data.role, "Seller");
    await request(adminPath + "/status", "PATCH", { status: "Blocked" }, seller, 403);
    console.log("Verified Seller approval requirement and stale role revocation.");

    const results = await Promise.allSettled([
      request("/admin/users/" + a.id + "/role", "PATCH", { role: "Buyer" }, a, [200, 409]),
      request("/admin/users/" + b.id + "/status", "PATCH", { status: "Blocked" }, b, [200, 409]),
    ]);
    assert.deepEqual(results.map(r => r.value?.status).sort(), [200, 409]);
    const active = await users.find({ role: "Admin", status: "Active" }).toArray();
    assert.equal(active.length, 1);
    const last = active[0]._id.equals(a.id) ? a : b;
    const removed = last === a ? b : a;
    await request("/me", "GET", undefined, removed, 401);
    const refused = await request("/admin/users/" + last.id + "/role", "PATCH", { role: "Buyer" }, last, 409);
    assert.equal(refused.body.error.code, "LAST_ADMIN");
    console.log("Concurrent demotion and block left exactly one active Admin.");
  } catch (error) {
    console.error("Security check failed", error.name, error.stack?.match(/security\.atlas\.mjs:\d+/)?.[0]);
    throw error;
  } finally {
    server.close();
    await sellerApplications.deleteOne({ _id: applicationId });
    for (const user of await users.find({ email: { $in: emails } }).toArray()) {
      await db.collection("session").deleteMany({ userId: user._id });
      await db.collection("account").deleteMany({ userId: user._id });
      await users.deleteOne({ _id: user._id, email: user.email });
    }
  }
});
