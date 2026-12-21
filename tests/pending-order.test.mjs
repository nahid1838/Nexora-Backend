import assert from "node:assert/strict";
import test from "node:test";
import { preparePendingOrder, splitAmount } from "../src/modules/checkout/pending-order.ts";

test("commission is rounded half-up per item and reconciles to gross", () => {
  for (const [amount, fee] of [[1, 0], [5, 1], [1000, 100], [1004, 100], [1005, 101], [Number.MAX_SAFE_INTEGER, 900719925474099]]) {
    const split = splitAmount(amount);
    assert.equal(split.commission.toNumber(), fee);
    assert.equal(split.net.toNumber() + fee, amount);
  }
  assert.throws(() => splitAmount(0));
  assert.throws(() => splitAmount(1.5));
});

test("pending orders reject unconfirmed input and browser-owned financial fields", async () => {
  const valid = { fromCart: true, fingerprint: "a".repeat(64), idempotencyKey: "example" };
  for (const extra of [{ status: "Paid" }, { buyerId: "other" }, { total: 1 }, { privateKey: "file" },
    { fingerprint: "" }, { idempotencyKey: " " }, { productIds: [] }]) {
    await assert.rejects(preparePendingOrder({}, { ...valid, ...extra }), { code: "INVALID_ORDER" });
  }
});
