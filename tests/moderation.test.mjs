import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { once } from "node:events";
import {
  checkDecision, parseDecision, parseDeletion,
} from "../src/modules/products/products.moderation.ts";

const sellerId = new ObjectId();
const adminId = new ObjectId();
const pending = { status: "Pending", sellerId, revision: 2 };
const approval = { status: "Approved", revision: 2 };

test("moderation requires a valid decision and a trimmed rejection reason", () => {
  const rejection = { status: "Rejected", revision: 2 };
  assert.equal(parseDecision({ ...rejection, reason: "  Update previews  " }).reason, "Update previews");
  for (const invalid of [
    rejection, { ...rejection, reason: "  " }, { ...rejection, reason: "a".repeat(1501) },
    { ...approval, reviewedBy: adminId }, { ...approval, revision: 0 }, { ...approval, revision: "2" },
    { status: "Deleted", revision: 2 }, { status: "Pending", revision: 2 },
  ]) {
    assert.throws(() => parseDecision(invalid), { code: "INVALID_DECISION" });
  }
  assert.throws(() => parseDeletion({ ...approval }), { code: "INVALID_REVISION" });
});

test("a former Seller cannot moderate or remove their own product after becoming Admin", () => {
  for (const action of [approval, parseDeletion({ revision: 2 }), { status: "Archived", revision: 2 }]) {
    assert.throws(() => checkDecision(pending, sellerId, action), { code: "SELF_REVIEW" });
  }
});

test("only current pending revisions can be approved or rejected", () => {
  checkDecision(pending, adminId, approval);
  assert.throws(() => checkDecision(pending, adminId, { ...approval, revision: 1 }), { status: 409 });
  for (const status of ["Archived", "Rejected", "Approved"]) {
    const product = { ...pending, status };
    assert.throws(() => checkDecision(product, adminId, approval), { status: 409 });
    assert.throws(() => checkDecision(product, adminId, { status: "Rejected", revision: 2, reason: "Edit" }), { status: 409 });
    checkDecision(product, adminId, parseDeletion({ revision: 2 }));
  }
});

test("all Admin product endpoints require a session before touching MongoDB", async t => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api/admin/products";
  for (const [method, path] of [["GET", ""], ["GET", "/id"], ["PATCH", "/id/status"], ["DELETE", "/id"]]) {
    const response = await fetch(base + path, { method });
    assert.equal(response.status, 401);
  }
});
