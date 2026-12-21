import assert from "node:assert/strict";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { verifyBuyerActivity } from "./buyer-activity.atlas.mjs";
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
    const dashboard = "/dashboard/buyer";
    await request(dashboard, "GET", undefined, {}, 401);
    await request(dashboard, "GET", undefined, admin, 403);
    const summary = async actor => (await request(dashboard + "?buyerId=" + buyer.id, "GET", undefined, actor)).body.data;
    const profile = await summary(buyer);
    assert.equal(profile.email, buyer.credentials.email);
    assert.equal(profile.name, "Temporary member");
    assert.equal(profile.applicationStatus, null);
    assert.equal(profile.phone, null);
    assert.equal(profile.bio, null);
    assert.ok(Date.parse(profile.joinedAt));
    assert.deepEqual(Object.keys(profile).sort(), [
      "activity", "applicationStatus", "bio", "email", "emailVerified", "image", "joinedAt", "name", "phone",
    ]);
    await request("/orders", "GET", undefined, {}, 401);
    await request("/orders", "GET", undefined, admin, 403);
    await verifyBuyerActivity(collections, buyer, other, summary, request);
    await submit({}, 401);
    await submit(admin, 403);
    await request("/applications/me", "GET", undefined, admin, 403);
    await request("/applications", "POST", { ...input, buyerId: other.id, status: "Approved" }, buyer, 422);
    const results = await Promise.all([submit(buyer, [201, 409]), submit(buyer, [201, 409])]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    const first = await own(buyer);
    assert.equal(first.status, "Pending");
    assert.equal((await summary(buyer)).applicationStatus, "Pending");
    const separate = await summary(other);
    assert.equal(separate.email, other.credentials.email);
    assert.equal(separate.applicationStatus, null);
    assert.equal(first.storeName, "Studio");
    assert.equal(first.contact, undefined);
    assert.equal(await own(other), null);
    assert.equal((await users.findOne({ _id: buyer.id })).role, "Buyer");
    console.log("Verified private status, Buyer-only access and simultaneous duplicate prevention.");

    const basePath = "/admin/applications";
    const approve = { status: "Approved" };
    const reject = { status: "Rejected", reason: "Clarify your products." };
    const review = (id, body, expected, actor = admin) =>
      request(basePath + "/" + id, "PATCH", body, actor, expected);
    await request(basePath, "GET", undefined, {}, 401);
    await request(basePath, "GET", undefined, buyer, 403);
    await request(basePath + "/" + first.id, "GET", undefined, other, 403);
    await review(first.id, approve, 403, buyer);
    await review(first.id, { status: "Rejected" }, 422);
    await review(first.id, { ...approve, buyerId: other.id }, 422);
    await review("invalid", approve, 400);
    await review(new ObjectId().toHexString(), approve, 404);
    const list = await request(basePath + "?status=Pending&pageSize=1", "GET", undefined, admin);
    assert.equal(list.body.meta.pageSize, 1);
    assert.equal(list.body.data[0].status, "Pending");
    assert.equal(list.body.data[0].contact, undefined);
    const detail = await request(basePath + "/" + first.id, "GET", undefined, admin);
    assert.equal(detail.body.data.contact, input.contact);
    assert.equal(detail.body.data.buyerId, buyer.id.toHexString());
    assert.equal((await review(first.id, reject, 200)).body.data.role, "Buyer");
    const firstId = new ObjectId(first.id);
    assert.equal((await own(buyer)).reason, "Clarify your products.");
    assert.equal((await summary(buyer)).applicationStatus, "Rejected");
    console.log("Verified private Buyer overview, account isolation and current application status.");
    await submit(buyer, 201);
    const next = await own(buyer);
    assert.notEqual(next.id, first.id);
    assert.equal(next.reason, undefined);
    assert.equal(await sellerApplications.countDocuments({ buyerId: buyer.id }), 2);
    assert.equal((await sellerApplications.findOne({ _id: firstId })).status, "Rejected");
    await review(first.id, approve, 409);
    assert.equal((await own(buyer)).status, "Pending");

    // Fail the promotion after the decision write to verify transaction rollback.
    await users.updateOne({ _id: buyer.id }, { $set: { status: "Blocked" } });
    await review(next.id, approve, 409);
    const rolledBack = await sellerApplications.findOne({ _id: new ObjectId(next.id) });
    assert.equal(rolledBack.status, "Pending");
    assert.equal(rolledBack.reviewedBy, undefined);
    await users.updateOne({ _id: buyer.id }, { $set: { status: "Active" } });

    const secondAdmin = await fixture(true);
    const decisions = await Promise.all([
      review(next.id, approve, [200, 409]),
      review(next.id, approve, [200, 409], secondAdmin),
    ]);
    assert.deepEqual(decisions.map(r => r.status).sort(), [200, 409]);
    await review(next.id, reject, 409);
    const promoted = await users.findOne({ _id: buyer.id });
    assert.equal(promoted.role, "Seller");
    assert.deepEqual(promoted.store, { name: "Studio", description: input.description });
    const approved = await sellerApplications.findOne({ _id: new ObjectId(next.id) });
    assert.ok(approved.reviewedBy.equals(promoted.roleChangedBy));
    assert.equal(await db.collection("session").countDocuments({ userId: buyer.id }), 0);
    await request("/applications/me", "GET", undefined, buyer, 401);
    const seller = await login(buyer);
    assert.equal((await own(seller)).status, "Approved");
    await submit(seller, 403);
    assert.equal(await own(other), null);
    await request(basePath, "GET", undefined, seller, 403);
    await submit(other, 201);
    const pending = await own(other);
    await users.updateOne({ _id: other.id }, { $set: { role: "Admin" } });
    const ownAdmin = await login(other);
    const denied = await review(pending.id, approve, 403, ownAdmin);
    assert.equal(denied.body.error.code, "SELF_REVIEW");
    console.log("Verified Admin review, self-review denial, rollback, competing decisions and session revocation.");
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
