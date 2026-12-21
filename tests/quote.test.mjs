import assert from "node:assert/strict";
import test from "node:test";
import { calculateQuote } from "../src/modules/checkout/quote.ts";

const a = { id: "a", sellerId: "one", regular: 1234, effectivePrice: 999 };
const b = { id: "b", sellerId: "two", regular: 120, effectivePrice: 120 };

test("multi-seller quote uses exact poisha and detects changed prices or products", () => {
  const quote = calculateQuote("buyer", [a, b]);
  assert.equal(quote.subtotal, 1354);
  assert.equal(quote.discount, 235);
  assert.equal(quote.total, 1119);
  assert.equal(calculateQuote("buyer", [b, a], quote.fingerprint).total, 1119);
  for (const changed of [[a], [a, { ...b, effectivePrice: 119 }]]) {
    assert.throws(() => calculateQuote("buyer", changed, quote.fingerprint), { code: "QUOTE_CHANGED" });
  }
  assert.throws(() => calculateQuote("other", [a, b], quote.fingerprint), { code: "QUOTE_CHANGED" });
});

test("invalid prices and unsafe totals fail closed", () => {
  for (const effectivePrice of [0, -1, 1.2, 1235]) {
    assert.throws(() => calculateQuote("buyer", [{ ...a, effectivePrice }]), { code: "INVALID_PRICE" });
  }
  assert.throws(() => calculateQuote("buyer", [a, { ...b, regular: Number.MAX_SAFE_INTEGER }]), { code: "TOTAL_TOO_LARGE" });
});
