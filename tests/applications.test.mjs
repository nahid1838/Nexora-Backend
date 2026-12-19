import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { applicationId, parseApplication, parseReview, reviewFilters } from "../src/modules/applications/applications.schema.ts";
import { applicationSummary } from "../src/modules/applications/applications.service.ts";

const input = { storeName: "Studio", description: "Digital art", contact: "artist@example.org" };

test("reviews accept only decisions with valid applicant feedback", () => {
  assert.deepEqual(parseReview({ status: "Approved" }), { status: "Approved" });
  assert.equal(parseReview({ status: "Rejected", reason: "  Explain the products  " }).reason, "Explain the products");
  for (const body of [
    { status: "Pending" }, { status: "Rejected" }, { status: "Rejected", reason: "  " },
    { status: "Approved", reason: "a".repeat(1501) }, { status: "Approved", role: "Seller" },
    { status: "Approved", reviewedBy: new ObjectId() }, { status: "Approved", buyerId: "other" },
  ]) {
    assert.throws(() => parseReview(body), { code: "INVALID_REVIEW" });
  }
});

test("review queries validate the attempt ID, status and page size", () => {
  const id = new ObjectId();
  assert.ok(applicationId(id.toHexString()).equals(id));
  assert.throws(() => applicationId("not-an-id"), { code: "INVALID_ID" });
  assert.deepEqual(reviewFilters({ status: "Pending", page: "2" }), { status: "Pending", page: 2, pageSize: 12 });
  assert.throws(() => reviewFilters({ status: { $ne: "Rejected" } }), { code: "INVALID_STATUS" });
  assert.throws(() => reviewFilters({ pageSize: "51" }), { code: "INVALID_PAGE" });
});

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
