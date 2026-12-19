import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import { verifyAdmin, verifyBuyer, verifySeller } from "../src/middleware/requireRole.ts";
import { requestLimit } from "../src/middleware/rateLimit.ts";
import { errorHandler } from "../src/middleware/errorHandler.ts";
import { profileSchema, roleSchema, statusSchema } from "../src/modules/users/users.schema.ts";

test("each role guard allows only its own role and fails closed without identity", () => {
  const guards = { Admin: verifyAdmin, Seller: verifySeller, Buyer: verifyBuyer };
  for (const [expected, guard] of Object.entries(guards)) {
    assert.throws(() => guard({}, { locals: {} }, () => {}), { status: 401 });
    for (const role of [...Object.keys(guards), "Guest"]) {
      let allowed = false;
      const run = () => guard({}, { locals: { member: { role } } }, () => { allowed = true; });
      if (role === expected) run();
      else assert.throws(run, { status: 403 });
      assert.equal(allowed, role === expected);
    }
  }
});

test("strict inputs reject ownership, privilege, operator and invalid URL changes", () => {
  for (const input of [{}, { name: " " }, { phone: 1 }, { image: "data:text/plain,abc" },
    { name: "A", userId: "other" }, { email: "a@example.com" }, { status: "Active" },
    { role: "Admin" }, { $set: { role: "Admin" } }, { name: { $ne: null } }, { "store.name": "A" }]) {
    assert.equal(profileSchema.safeParse(input).success, false);
  }
  assert.deepEqual(profileSchema.parse({ name: " Alice ", bio: null }), { name: "Alice", bio: null });
  assert.equal(roleSchema.safeParse({ role: "admin" }).success, false);
  assert.equal(statusSchema.safeParse({ status: "Blocked", role: "Admin" }).success, false);
});

test("rate limit returns a safe 429 and ignores untrusted forwarded addresses", async t => {
  const app = express();
  app.use(requestLimit(1));
  app.get("/", (_request, response) => response.sendStatus(200));
  app.use(errorHandler);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(url)).status, 200);
  const result = await fetch(url, { headers: { "x-forwarded-for": "192.0.2.1" } });
  assert.equal(result.status, 429);
  assert.ok(result.headers.get("retry-after"));
  assert.equal((await result.json()).error.code, "RATE_LIMIT");
});
