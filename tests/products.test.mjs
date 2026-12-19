import test from "node:test";
import assert from "node:assert/strict";
import { Long, ObjectId } from "mongodb";
import { parseProductFields } from "../src/modules/products/products.schema.ts";
import { parseProductFile } from "../src/modules/products/product-file.ts";
import { validateProduct } from "../src/modules/products/products.service.ts";

const categoryId = new ObjectId();
const fields = {
  name: "  Icon kit ", categoryId: categoryId.toHexString(),
  shortDescription: "A small set", description: "A collection of original icons",
  thumbnail: "https://i.ibb.co/test/icons.png", previews: ["https://i.ibb.co/test/demo.webp"],
  tags: [" design ", "icons"], regular: "35000",
};
// Small fixture limits exercise both sides of the threshold without real uploads.
const policy = { maxBytes: 1024, formats: [{ extension: "zip", mime: "application/zip" }] };
const file = { filename: "icons.ZIP", mime: "application/zip", bytes: 1024 };

test("map names, trim labels and derive BSON prices from integer poisha", () => {
  const product = parseProductFields(fields);
  assert.equal(product.title, "Icon kit");
  assert.deepEqual(product.tags, ["design", "icons"]);
  assert.ok(product.categoryId.equals(categoryId));
  assert.ok(Long.isLong(product.regular));
  assert.equal(product.effectivePrice.toNumber(), 35000);
  assert.equal("discountPrice" in product, false);
  const sale = parseProductFields({ ...fields, discountPrice: 1 });
  assert.equal(sale.effectivePrice.toNumber(), 1);
  assert.equal(sale.discountPrice.toNumber(), 1);
});

function invalid(change) {
  assert.throws(() => parseProductFields({ ...fields, ...change }), { code: "INVALID_PRODUCT" });
}

test("reject malformed prices and discounts that are not lower", () => {
  for (const value of [null, true, "", 0, -1, 1.2, "1.2", "3e2", "9007199254740992", Infinity]) {
    invalid({ regular: value });
    invalid({ discountPrice: value });
  }
  invalid({ discountPrice: "35000" });
  invalid({ discountPrice: 35001 });
});

test("reject empty, malformed, oversized and server-controlled fields", () => {
  for (const key of Object.keys(fields)) invalid({ [key]: undefined });
  for (const key of ["name", "description", "shortDescription"]) invalid({ [key]: "  " });
  for (const key of ["sellerId", "status", "effectivePrice", "revision", "file", "searchTerms", "$set"]) {
    invalid({ [key]: "injected" });
  }
  invalid({ name: "a".repeat(513) });
  invalid({ description: "a".repeat(20001) });
  invalid({ categoryId: "invalid" });
  invalid({ categoryId: { $ne: null } });
  invalid({ tags: [] });
  invalid({ tags: [" "] });
  invalid({ tags: Array(51).fill("tag") });
  invalid({ software: [" "] });
});

test("require bounded previews and direct public image links", () => {
  invalid({ previews: [] });
  invalid({ previews: Array(21).fill(fields.thumbnail) });
  for (const url of [
    "http://i.ibb.co/test/demo.png", "https://i.ibb.co.example.org/test/a.jpg",
    "https://user@i.ibb.co/test/demo.png", "https://i.ibb.co/test/demo.svg",
    "https://i.ibb.co/test/demo.png?token=secret", "data:image/png;base64,abc",
  ]) {
    invalid({ thumbnail: url });
    invalid({ previews: [url] });
  }
});

test("check private file size, extension and MIME together and discard the client filename", () => {
  assert.deepEqual(parseProductFile(file, policy), { type: "zip", bytes: 1024 });
  for (const change of [
    { bytes: 0 }, { bytes: 1.5 }, { bytes: 1025 }, { bytes: "8" }, { key: "private" },
    { filename: "../icons.zip" }, { filename: "icons.zip.exe" }, { mime: "image/png" },
  ]) {
    assert.throws(() => parseProductFile({ ...file, ...change }, policy), { status: 422 });
  }
  assert.throws(() => parseProductFile(null, policy), { status: 422 });
  assert.throws(() => parseProductFile(file, { ...policy, formats: [] }), { status: 503 });
});

test("require an existing active category and pass through the transaction session", async () => {
  const session = {};
  const categories = {
    async findOne(filter, options) {
      assert.equal(options.session, session);
      assert.equal(filter.active, true);
      return filter._id.equals(categoryId) && this.active ? { _id: categoryId } : null;
    },
    active: true,
  };
  const check = input => validateProduct(categories, input, file, policy, session);
  const valid = await check(fields);
  assert.equal(valid.file.type, "zip");
  await assert.rejects(check({ ...fields, categoryId: new ObjectId().toHexString() }), { code: "INVALID_CATEGORY" });
  categories.active = false;
  await assert.rejects(check(fields), { code: "INVALID_CATEGORY" });
});
