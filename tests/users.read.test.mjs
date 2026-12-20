import assert from "node:assert/strict";
import test from "node:test";
import { userFilters } from "../src/modules/users/users.read.ts";

test("Admin search combines literal text, status and role", () => {
  const filters = userFilters({ q: " A+b. ", role: "Seller", status: "Active" });
  assert.equal(filters.role, "Seller");
  assert.equal(filters.status, "Active");
  assert.ok(filters.$or[1].email.test("a+b.@example.invalid"));
  assert.ok(!filters.$or[1].email.test("aabx"));
  assert.ok(!userFilters({ q: ".*" }).$or[0].name.test("Taylor"));
  assert.deepEqual(userFilters({ q: "  " }), {});
});

test("Admin list rejects malformed and unknown filters", () => {
  for (const query of [{ role: "Owner" }, { status: "Deleted" }, { q: ["x"] }, { q: "x".repeat(101) }, { extra: true }]) {
    assert.throws(() => userFilters(query), { status: 422 });
  }
});
