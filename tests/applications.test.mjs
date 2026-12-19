import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { parseApplication } from "../src/modules/applications/applications.schema.ts";
import { applicationSummary } from "../src/modules/applications/applications.service.ts";

const input = { storeName: "Studio", description: "Digital art", contact: "artist@example.org" };

test("seller applications trim text and accept email or phone", () => {
  assert.deepEqual(parseApplication({ ...input, storeName: " Studio " }), input);
  const contact = "+880 1712-345678";
  assert.equal(parseApplication({ ...input, contact }).contact, contact);
});

test("reject invalid fields and client-supplied ownership or review fields", () => {
  for (const change of [
    { storeName: " " }, { storeName: "a".repeat(81) }, { description: "" },
    { description: "x".repeat(1501) }, { contact: "bad@" }, { contact: "123---4" },
    { buyerId: "other" }, { role: "Seller" }, { status: "Approved" }, { reviewedBy: "me" },
  ]) {
    assert.throws(() => parseApplication({ ...input, ...change }), { code: "INVALID_INPUT" });
  }
});

test("application summary exposes feedback without private fields", () => {
  const _id = new ObjectId();
  const createdAt = new Date();
  const result = applicationSummary({
    ...input, _id, createdAt, status: "Rejected", reason: "Describe the work",
    buyerId: new ObjectId(), reviewedBy: new ObjectId(),
  });
  assert.deepEqual(result, {
    id: _id.toHexString(), createdAt, storeName: "Studio", status: "Rejected", reason: "Describe the work",
  });
});
