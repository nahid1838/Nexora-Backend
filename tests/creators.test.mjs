import test from "node:test";
import assert from "node:assert/strict";
import { directoryOptions } from "../src/modules/creators/directory.ts";

test("creator directory bounds pages, search and sorting", () => {
  assert.deepEqual(directoryOptions({ page: "2", q: " Art.* " }), {
    page: 2, pageSize: 20, field: "sales", search: "art.*",
  });
  assert.equal(directoryOptions({ sort: "products" }).field, "productCount");
  assert.equal(directoryOptions({ sort: "newest" }).field, "joined");
  for (const query of [{ page: "0" }, { q: ["a"] }, { q: "a".repeat(81) }, { sort: "email" }]) {
    assert.throws(() => directoryOptions(query), { status: 400 });
  }
});
