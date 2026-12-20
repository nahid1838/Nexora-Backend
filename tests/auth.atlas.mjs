import assert from "node:assert/strict";
import { once } from "node:events";
import { ObjectId } from "mongodb";
import { randomBytes } from "node:crypto";
import { decodeJwt } from "jose";
import { app } from "../src/app.ts";
import { env } from "../src/config/env.ts";
import { getAuth } from "../src/config/auth.ts";
import { runCommand } from "../src/database/command.ts";

await runCommand(async ({ db, collections }) => {
  const proxy = process.argv.includes("--proxy");
  const server = app.listen(proxy ? env.port : 0, "127.0.0.1");
  await once(server, "listening");
  const origin = proxy ? "http://127.0.0.1:15103/api/" : "http://127.0.0.1:" + server.address().port + "/api/";
  const email = new ObjectId().toHexString() + "@example.invalid";
  const password = "Ab" + randomBytes(12).toString("hex");
  const input = { name: "Phase Four", image: "https://example.invalid/avatar.png", email, password };
  let cookie = "";
  async function call(path, body, token, expected = 200) {
    const headers = { origin: env.siteOrigin, "content-type": "application/json", cookie };
    if (token) headers.authorization = "Bearer " + token;
    const result = await fetch(origin + path, {
      headers, method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    });
    console.log(path, result.status);
    const data = await result.json();
    assert.equal(result.status, expected);
    const sessionCookie = result.headers.getSetCookie().find(value => value.includes("session_token="));
    if (sessionCookie) {
      assert.match(sessionCookie, /httponly/i);
      if (path.endsWith("/email")) assert.match(sessionCookie, /max-age=[1-9]/i);
      cookie = sessionCookie.split(";")[0];
    }
    return data;
  }
  const sessions = db.collection("session");
  const accounts = db.collection("account");
  try {
    await call("auth/sign-up/email", { ...input, role: "Admin" }, null, 400);
    await call("auth/sign-up/email", { ...input, status: "Active" }, null, 400);
    await call("auth/sign-up/email", { ...input, password: "abcdef" }, null, 422);
    const race = await Promise.allSettled([0, 1].map(async () => {
      const result = await fetch(origin + "auth/sign-up/email", {
        method: "POST", headers: { origin: env.siteOrigin, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      return result;
    }));
    const responses = race.filter(r => r.status === "fulfilled").map(r => r.value);
    console.log("Concurrent registrations", responses.map(r => r.status));
    assert.equal(responses.length, 2);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
    const success = responses.find(r => r.ok);
    const signupCookie = success.headers.getSetCookie().find(value => value.includes("session_token="));
    assert.match(signupCookie, /httponly/i);
    assert.match(signupCookie, /max-age=[1-9]/i);
    cookie = signupCookie.split(";")[0];
    const created = await success.json();
    assert.equal(created.user.role, "Buyer");
    assert.equal(created.user.image, input.image);
    assert.ok(cookie.includes("session_token="));
    assert.equal(created.token, undefined);
    const user = await collections.users.findOne({ email });
    assert.ok(user._id instanceof ObjectId);
    assert.equal(user._id.toHexString(), created.user.id);
    assert.equal(user.status, "Active");
    assert.equal(user.password, undefined);
    const userId = user._id;
    const account = await accounts.findOne({ userId });
    assert.ok(account.userId instanceof ObjectId && account._id instanceof ObjectId);
    assert.equal(account.providerId, "credential");
    assert.ok(account.password && account.password !== password);
    const session = await sessions.findOne({ userId });
    assert.ok(session.userId instanceof ObjectId && session._id instanceof ObjectId);
    assert.equal((await call("auth/get-session")).user.id, created.user.id);
    await call("auth/update-user", { role: "Admin" }, null, 404);
    await call("auth/sign-up/email", { ...input, email: email.toUpperCase() }, null, 400);
    assert.equal(await collections.users.countDocuments({ email }), 1);
    assert.equal(await accounts.countDocuments({ userId }), 1);
    assert.equal(await sessions.countDocuments({ userId }), 1);
    assert.equal((await collections.users.indexes()).filter(i => i.unique && i.key.email === 1).length, 1);
    assert.ok((await accounts.indexes()).some(i => i.unique && i.key.providerId && i.key.accountId));
    assert.ok((await sessions.indexes()).some(i => i.unique && i.key.token));
    const { token } = await call("auth/token");
    const payload = decodeJwt(token);
    assert.equal(payload.sid, session._id.toHexString());
    assert.equal(payload.sub, created.user.id);
    assert.equal(payload.exp - payload.iat, 300);
    assert.equal(payload.email, undefined);
    const { keys } = await call("auth/jwks");
    assert.ok(keys.length && keys.every(key => !key.d && !key.privateKey));
    assert.deepEqual((await call("me", null, token)).data, created.user);
    await call("me", null, null, 401);
    await call("me", null, token.slice(0, -8) + "invalidx", 401);
    const auth = await getAuth();
    const expired = await auth.api.signJWT({ body: { payload: { sub: payload.sub, sid: payload.sid, exp: 1 } } });
    await call("me", null, expired.token, 401);
    for (const override of [{ aud: "other" }, { iss: "https://example.invalid" }, { sid: new ObjectId().toHexString() }]) {
      const signed = await auth.api.signJWT({ body: { payload: { sub: payload.sub, sid: payload.sid, ...override } } });
      await call("me", null, signed.token, 401);
    }
    await collections.users.updateOne({ _id: userId }, { $set: { status: "Blocked" } });
    await call("me", null, token, 403);
    await call("auth/token", null, null, 403);
    await call("auth/get-session", null, null, 403);
    await call("auth/sign-in/email", { email, password }, null, 401);
    assert.equal(await sessions.countDocuments({ userId }), 1);
    await collections.users.updateOne({ _id: userId }, { $set: { status: "Active" } });
    await call("auth/sign-out", {});
    assert.equal((await call("auth/get-session")).user, null);
    await call("me", null, token, 401);
    assert.equal(await sessions.countDocuments({ userId }), 0);
    await call("auth/sign-in/email", { email, password: "wrong" }, null, 401);
    await call("auth/sign-in/email", { email, password });
    assert.deepEqual((await call("auth/get-session")).user, created.user);
    const second = await call("auth/token");
    await sessions.updateOne({ userId }, { $set: { expiresAt: new Date(0) } });
    await call("me", null, second.token, 401);
    assert.equal((await call("auth/get-session")).user, null);
    const names = (await db.listCollections().toArray()).map(c => c.name).sort();
    assert.deepEqual(names, [...Object.keys(collections), "account", "session", "verification", "jwks"].sort());
    for (const name of ["users","session","account","verification","jwks"]) {
      console.log(name, (await db.collection(name).indexes()).map(i => i.name));
    }
    console.log("Live authentication checks passed.");
  } catch (error) {
    console.error("Check failed", error.name, error.stack?.match(/auth\.atlas\.mjs:\d+/)?.[0]);
    throw error;
  } finally {
    server.close();
    for (const { _id } of await collections.users.find({ email }).toArray()) {
      await sessions.deleteMany({ userId: _id });
      await accounts.deleteMany({ userId: _id });
      await collections.users.deleteOne({ _id, email });
    }
  }
});
