import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { env } from "../src/config/env.ts";
import { runCommand } from "../src/database/command.ts";

await runCommand(async ({ db, collections }) => {
  const { users, sellerApplications } = collections;
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  const emails = [];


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
    const buyer = await fixture(false);
    const other = await fixture(false);
    const admin = await fixture(true);
    const input = { storeName: " Studio ", description: "Original icons", contact: "test@example.com" };
    const submit = (actor, expected) => request("/applications", "POST", input, actor, expected);
    const own = async actor => (await request("/applications/me", "GET", undefined, actor)).body.data;

    assert.equal(await own(buyer), null);
    await submit({}, 401);
    await submit(admin, 403);
    await request("/applications/me", "GET", undefined, admin, 403);
    await request("/applications", "POST", { ...input, buyerId: other.id, status: "Approved" }, buyer, 422);
    const results = await Promise.all([submit(buyer, [201, 409]), submit(buyer, [201, 409])]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const first = await own(buyer);
    assert.equal(first.status, "Pending");
    assert.equal(first.storeName, "Studio");
    assert.equal(first.contact, undefined);
    assert.equal(await own(other), null);
    assert.equal((await users.findOne({ _id: buyer.id })).role, "Buyer");
    console.log("Verified private status, Buyer-only access and simultaneous duplicate prevention.");

    // Simulate later review decisions only on records belonging to this test.
    const decision = { reviewedBy: admin.id, reviewedAt: new Date(), updatedAt: new Date() };
    const firstId = new ObjectId(first.id);
    await sellerApplications.updateOne({ _id: firstId, buyerId: buyer.id }, {
      $set: { ...decision, status: "Rejected", reason: "Clarify your products." },
    });
    assert.equal((await own(buyer)).reason, "Clarify your products.");
    await submit(buyer, 201);
    const next = await own(buyer);
    assert.notEqual(next.id, first.id);
    assert.equal(next.reason, undefined);
    assert.equal(await sellerApplications.countDocuments({ buyerId: buyer.id }), 2);
    assert.equal((await sellerApplications.findOne({ _id: firstId })).status, "Rejected");
    await sellerApplications.updateOne({ _id: new ObjectId(next.id), buyerId: buyer.id }, {
      $set: { ...decision, status: "Approved" },
    });
    await submit(buyer, 409);
    await users.updateOne({ _id: buyer.id }, { $set: {
      role: "Seller", store: { name: "Studio", description: input.description },
    } });
    const seller = await login(buyer);
    assert.equal((await own(seller)).status, "Approved");
    await submit(seller, 403);
    assert.equal(await own(other), null);
    console.log("Verified rejection feedback, new attempt, retained history and approved Seller access.");
  } catch (error) {
    console.error("Application check failed", error.name, error.stack?.match(/applications\.atlas\.mjs:\d+/)?.[0]);
    throw error;
  } finally {
    server.close();
    for (const user of await users.find({ email: { $in: emails } }).toArray()) {
      await sellerApplications.deleteMany({ buyerId: user._id });
      await db.collection("session").deleteMany({ userId: user._id });
      await db.collection("account").deleteMany({ userId: user._id });
      await users.deleteOne({ _id: user._id, email: user.email });
    }
  }
});
