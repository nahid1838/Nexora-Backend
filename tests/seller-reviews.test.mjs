import assert from "node:assert/strict";
import test from "node:test";
import { ObjectId } from "mongodb";
import {
  reviewBounds, reviewLine, reviewPipeline, reviewQuery,
} from "../src/modules/dashboard/seller-reviews.ts";

const first = new ObjectId();
const second = new ObjectId();
const foreign = new ObjectId();
const options = page => ({ page, pageSize: 10 });

test("review query accepts only an owned product and a whole star rating", () => {
  assert.deepEqual(reviewQuery({}), {});

  const filters = reviewQuery({ productId: first.toHexString(), rating: "4", page: "2" });
  assert.equal(filters.productId.toHexString(), first.toHexString());
  assert.equal(filters.rating, 4);

  assert.deepEqual(reviewQuery({ page: "2", pageSize: "5" }), {});
  assert.throws(() => reviewQuery({ comment: "nice" }), { code: "INVALID_QUERY", status: 400 });
  assert.throws(() => reviewQuery({ productId: "not-an-id" }), { code: "INVALID_ID", status: 400 });
  assert.throws(() => reviewQuery({ productId: "a".repeat(23) }), { code: "INVALID_ID", status: 400 });
  for (const rating of ["0", "6", "3.5", "five", "", ["3"]]) {
    assert.throws(() => reviewQuery({ rating }), { code: "INVALID_RATING", status: 400 }, String(rating));
  }
  assert.equal(reviewQuery({ rating: "1" }).rating, 1);
  assert.equal(reviewQuery({ rating: "5" }).rating, 5);
});

test("product bounds keep a foreign listing out without an extra stage", () => {
  assert.deepEqual(reviewBounds([first, second]), [first, second]);
  assert.deepEqual(reviewBounds([first, second], second), [second]);
  assert.deepEqual(reviewBounds([first, second], foreign), []);
  assert.deepEqual(reviewBounds([], foreign), []);
});

test("review pipeline filters once, then pages and counts the same stream", () => {
  const pipeline = reviewPipeline([first, second], { rating: 4 }, options(2));
  assert.deepEqual(pipeline[0], {
    $match: { status: "Visible", deletedAt: { $exists: false }, productId: { $in: [first, second] }, rating: 4 },
  });
  assert.deepEqual(pipeline[1], { $sort: { createdAt: -1, _id: -1 } });

  assert.equal(pipeline[2].$lookup.from, "products");
  assert.deepEqual(pipeline[3], { $unwind: "$listing" });
  assert.equal(pipeline[4].$lookup.from, "users");
  assert.deepEqual(pipeline[4].$lookup.pipeline, [{ $match: { status: "Active" } }, { $project: { name: 1 } }]);
  assert.deepEqual(pipeline[5], { $unwind: "$author" });

  const facet = pipeline[6].$facet;
  assert.deepEqual(facet.rows[0], { $skip: 10 });
  assert.deepEqual(facet.rows[1], { $limit: 10 });
  assert.deepEqual(Object.keys(facet.rows[2].$project).sort(),
    ["_id", "comment", "createdAt", "id", "product", "productId", "rating", "reviewer"]);
  assert.deepEqual(facet.count, [{ $count: "total" }]);

  // Without a rating filter the match stays on ownership and visibility only.
  assert.deepEqual(reviewPipeline([first], {}, options(1))[0], {
    $match: { status: "Visible", deletedAt: { $exists: false }, productId: { $in: [first] } },
  });
});

test("review cards never carry the buyer, order or email", () => {
  const card = reviewLine({
    id: "a".repeat(24), productId: "b".repeat(24), product: "Alpha pack",
    reviewer: "Taylor Blake", rating: 5, comment: "Exactly what I needed.",
    createdAt: new Date("2026-12-18T10:00:00Z"),
  });
  assert.deepEqual(Object.keys(card).sort(),
    ["comment", "createdAt", "id", "product", "productId", "rating", "reviewer"]);
  assert.equal(card.createdAt, "2026-12-18T10:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(card), /buyerId|orderId|email|Moderated|Deleted/i);
});
