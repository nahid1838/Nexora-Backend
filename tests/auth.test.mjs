import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { app } from "../src/app.ts";
import { credentials } from "../src/modules/auth/validation.ts";
import { env, readAuthEnv } from "../src/config/env.ts";

test("auth configuration fails closed on incomplete or mismatched settings", () => {
  const config = { BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "x".repeat(48) };
  assert.equal(readAuthEnv(config).google, undefined);
  assert.throws(() => readAuthEnv({ ...config, GOOGLE_CLIENT_ID: "only" }));
  assert.throws(() => readAuthEnv({ ...config, BETTER_AUTH_SECRET: "" }));
  assert.throws(() => readAuthEnv({ ...config, SITE_ORIGIN: "https://example.org" }));
  assert.throws(() => readAuthEnv({ ...config, SITE_ORIGIN: config.BETTER_AUTH_URL, NODE_ENV: "production" }));
});

test("registration normalizes email, validates photo and password, and denies unknown fields", () => {
  const form = { name: "  Test ", image: "https://example.invalid/avatar", email: " Person@Example.invalid ", password: "ABCdef" };
  assert.equal(credentials(form, true).email, "person@example.invalid");
  for (const value of ["abcde", "ABCDEF", "abcdef", "Abc", null]) {
    assert.throws(() => credentials({ ...form, password: value }, true), { status: 422 });
  }
  for (const value of ["", "http://example.org", "javascript:alert(1)", "https://secret@example.org"]) {
    assert.throws(() => credentials({ ...form, image: value }, true), { status: 422 });
  }
  for (const field of ["role", "status", "store", "emailVerified", "callbackURL", "$set"]) {
    assert.throws(() => credentials({ ...form, [field]: "Admin" }, true), { status: 400 });
  }
});

test("unapproved endpoints, absent origin and missing bearer are denied offline", async t => {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  assert.equal((await fetch(base + "me")).status, 401);
  for (const path of ["update-user", "sign-jwt", "request-password-reset", "link-social"]) {
    const res = await fetch(base + "auth/" + path, { method: "POST", headers: { origin: env.siteOrigin } });
    assert.equal(res.status, 404);
  }
  const res = await fetch(base + "auth/sign-out", { method: "POST" });
  assert.equal(res.status, 403);
});
