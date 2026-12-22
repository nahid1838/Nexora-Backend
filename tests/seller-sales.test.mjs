import assert from "node:assert/strict";
import test from "node:test";
import { Long, ObjectId } from "mongodb";
import {
  dayEnd, dayStart, literal, saleLine, salesMatch, salesPipeline, salesQuery,
} from "../src/modules/dashboard/seller-sales.ts";
import { transaction, transactionPipeline } from "../src/modules/dashboard/seller-earnings.ts";

const seller = new ObjectId();
const options = page => ({ page, pageSize: 5 });

test("Dhaka day bounds cover the seller calendar day", () => {
  assert.equal(dayStart("2026-01-01").toISOString(), "2025-12-31T18:00:00.000Z");
  assert.equal(dayEnd(dayStart("2026-01-01")).toISOString(), "2026-01-01T17:59:59.999Z");
  // The year boundary still closes the final millisecond of the Dhaka day.
  assert.equal(dayEnd(dayStart("2027-01-01")).toISOString(), "2027-01-01T17:59:59.999Z");
});

test("sales query accepts only supported, well formed filters", () => {
  assert.deepEqual(salesQuery({}), { q: "" });
  const range = salesQuery({ from: "2026-11-01", to: "2026-11-30", q: "  icons  ", page: "2" });
  assert.equal(range.q, "icons");
  assert.equal(range.from.toISOString(), "2026-10-31T18:00:00.000Z");
  assert.equal(range.to.toISOString(), "2026-11-30T17:59:59.999Z");

  assert.throws(() => salesQuery({ buyerId: "one" }), { code: "INVALID_QUERY", status: 400 });
  assert.throws(() => salesQuery({ q: "x".repeat(101) }), { code: "INVALID_QUERY", status: 400 });
  assert.throws(() => salesQuery({ q: ["a", "b"] }), { code: "INVALID_QUERY", status: 400 });
  for (const from of ["2026-02-30", "2026-13-01", "01/02/2026", "2026-1-2"]) {
    assert.throws(() => salesQuery({ from }), { code: "INVALID_DATE", status: 400 }, from);
  }
  assert.throws(() => salesQuery({ from: "2026-12-05", to: "2026-12-04" }),
    { code: "INVALID_RANGE", status: 400 });
});

test("search text is matched literally", () => {
  const pattern = new RegExp(literal("(a+b).$"), "i");
  assert.ok(pattern.test("(a+b).$"));
  assert.ok(!pattern.test("aab"));
  assert.equal(literal("Studio pack"), "Studio pack");
});

test("sales match keeps only this seller's completed paid lines", () => {
  const match = salesMatch(seller, {});
  assert.equal(match.status, "Completed");
  assert.equal(match["payment.status"], "Paid");
  assert.equal(match["items.sellerId"], seller);
  assert.ok(!("paidAt" in match));

  const range = { from: dayStart("2026-12-01"), to: dayEnd(dayStart("2026-12-31")) };
  assert.deepEqual(salesMatch(seller, range).paidAt, { $gte: range.from, $lte: range.to });
});

test("sales pipeline unwinds, rechecks the seller and pages stably", () => {
  const pipeline = salesPipeline(seller, {}, "Studio", options(2));
  assert.deepEqual(pipeline[0], { $match: salesMatch(seller, {}) });
  assert.deepEqual(pipeline[1], { $unwind: "$items" });
  assert.deepEqual(pipeline[2], { $match: { "items.sellerId": seller } });
  assert.ok(pipeline[3].$match.$expr, "search stage present");
  const facet = pipeline.at(-1).$facet;
  assert.deepEqual(facet.rows[0], { $sort: { paidAt: -1, _id: -1, "items.productId": 1 } });
  assert.deepEqual(facet.rows[1], { $skip: 5 });
  assert.deepEqual(facet.rows[2], { $limit: 5 });
  assert.deepEqual(facet.count, [{ $count: "total" }]);

  // Without search there is no extra match stage.
  assert.equal(salesPipeline(seller, {}, "", options(1)).length, 4);
});

test("sale lines report recorded poisha amounts that reconcile", () => {
  const line = saleLine({
    orderId: "a".repeat(24), paidAt: new Date("2026-12-01T10:00:00Z"),
    title: "Icon pack", quantity: 1,
    gross: Long.fromNumber(1005), commission: Long.fromNumber(101), net: Long.fromNumber(904),
  });
  assert.equal(line.gross, 1005);
  assert.equal(line.commission, 101);
  assert.equal(line.net, 904);
  assert.equal(line.gross, line.commission + line.net);
  assert.equal(line.paidAt, "2026-12-01T10:00:00.000Z");

  const unpaid = saleLine({
    orderId: "b".repeat(24), title: "No date", quantity: 1,
    gross: Long.fromNumber(0), commission: Long.fromNumber(0), net: Long.fromNumber(0),
  });
  assert.equal(unpaid.paidAt, null);
});

test("transaction history groups each order and pages by newest", () => {
  const pipeline = transactionPipeline(seller, options(3));
  assert.deepEqual(pipeline[0], { $match: { status: "Completed", "payment.status": "Paid", "items.sellerId": seller } });
  assert.deepEqual(pipeline[1], { $unwind: "$items" });
  assert.deepEqual(pipeline[2], { $match: { "items.sellerId": seller } });
  assert.deepEqual(pipeline[3].$group, {
    _id: "$_id", date: { $max: "$paidAt" },
    gross: { $sum: "$items.paidAmount" }, fee: { $sum: "$items.commission" }, share: { $sum: "$items.net" },
  });
  assert.deepEqual(pipeline[4], { $sort: { date: -1, _id: -1 } });
  const facet = pipeline.at(-1).$facet;
  assert.deepEqual(facet.rows[0], { $skip: 10 });
  assert.deepEqual(facet.rows[1], { $limit: 5 });

  const row = transaction({
    reference: "c".repeat(24), date: new Date("2026-12-02T09:30:00Z"),
    gross: Long.fromNumber(2010), fee: Long.fromNumber(201), share: Long.fromNumber(1809),
  });
  assert.equal(row.date, "2026-12-02T09:30:00.000Z");
  assert.equal(row.gross, row.fee + row.share);
  assert.equal(transaction({ reference: "d".repeat(24), gross: Long.fromNumber(0), fee: Long.fromNumber(0), share: Long.fromNumber(0) }).date, null);
});
