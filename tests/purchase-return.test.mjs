import assert from "node:assert/strict";
import test from "node:test";
import { googlePurchaseReturn, purchaseReturn } from "../src/modules/auth/purchase-return.ts";

test("Google purchase returns require the configured origin and exact local action", () => {
  const origin = "https://nexora.example";
  const id = "a".repeat(24);
  for (const path of ["/purchase/buy/" + id, "/purchase/cart/" + id, "/payment/pending?order=" + id,
    "/wishlist", "/products/" + id, "/dashboard/buyer/purchases", "/dashboard/buyer/purchases/" + id]) {
    assert.equal(purchaseReturn(path), path);
    assert.equal(googlePurchaseReturn(origin + path, origin), path);
    assert.equal(googlePurchaseReturn(origin + ".invalid" + path, origin), null);
    assert.equal(googlePurchaseReturn(origin + path + "?next=/admin", origin), null);
    assert.equal(purchaseReturn([path]), null);
  }
  assert.equal(purchaseReturn("/purchase/pay/" + id), null);
  assert.equal(purchaseReturn("/purchase/cart/invalid"), null);
  assert.equal(googlePurchaseReturn(null, origin), null);
});
