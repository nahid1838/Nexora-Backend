import test from "node:test";
import assert from "node:assert/strict";
import { Long, ObjectId } from "mongodb";
import { parseProductFields } from "../src/modules/products/products.schema.ts";
import { parseProductFile } from "../src/modules/products/product-file.ts";
import { validateProduct } from "../src/modules/products/products.service.ts";
import { catalogFilters, readCatalogSort, searchWords } from "../src/modules/products/catalog-filters.ts";
import { expectedRevision, productFilters, productId, productInput, searchTerms } from "../src/modules/products/products.input.ts";
import { sellerView } from "../src/modules/products/products.read.ts";

const categoryId = new ObjectId();
test("catalog sorting defaults to recent and rejects unknown or repeated values", () => {
  assert.equal(readCatalogSort(undefined), "recent");
  for (const sort of ["recent", "best", "priceAsc", "priceDesc"]) assert.equal(readCatalogSort(sort), sort);
  for (const bad of ["", "price", "constructor", ["best", "recent"], { price: 1 }]) {
    assert.throws(() => readCatalogSort(bad), { code: "INVALID_SORT" });
  }
});

test("catalog search normalizes Unicode and removes repeated terms", () => {
  assert.deepEqual(searchWords("ＦＩＧＭＡ, figma / বাংলা ZIP"), ["figma", "বাংলা", "zip"]);
  assert.deepEqual(searchWords("..."), []);
});

test("public filters validate price bounds, minimum ratings and ZIP files", () => {
  const match = catalogFilters({ minPrice: "0", maxPrice: "5050", rating: "4.5", fileType: "zip" });
  assert.equal(match.effectivePrice.$gte.toNumber(), 0);
  assert.equal(match.effectivePrice.$lte.toNumber(), 5050);
  assert.deepEqual(match.averageRating, { $gte: 4.5 });
  assert.equal(match["file.type"], "zip");
  for (const bad of [{ minPrice: "1.5" }, { minPrice: "-1" }, { maxPrice: "9007199254740992" },
    { minPrice: "2", maxPrice: "1" }, { rating: "5.1" }, { rating: ["4", "3"] }, { fileType: "pdf" }]) {
    assert.throws(() => catalogFilters(bad), { code: "INVALID_FILTER" });
  }
});

const fields = {
  name: "  Icon kit ", categoryId: categoryId.toHexString(),
  shortDescription: "A small set", description: "A collection of original icons",
  thumbnail: "https://i.ibb.co/test/icons.png", previews: ["https://i.ibb.co/test/demo.webp"],
  tags: [" design ", "icons"], regular: "35000",
};
// Small fixture limits exercise both sides of the threshold without real uploads.
const policy = { maxBytes: 1024, formats: [{ extension: "zip", mime: "application/zip" }] };
const file = { filename: "icons.ZIP", mime: "application/zip", bytes: 1024 };

test("product filters and revision checks reject invalid requests", () => {
  assert.equal(expectedRevision("2"), 2);
  for (const value of [undefined, 0, -1, "2x", ["1"], 1.5]) {
    assert.throws(() => expectedRevision(value), { code: "INVALID_REVISION" });
  }
  assert.throws(() => productId("invalid"), { code: "INVALID_ID" });
  assert.throws(() => productFilters({ status: ["Pending"] }), { code: "INVALID_STATUS" });
  assert.deepEqual(productFilters({ status: "Archived" }).filter, { status: "Archived" });
});

test("partial edits retain omitted values and validate the complete price pair", () => {
  const current = productInput({ ...fields, discountPrice: "400", software: "Figma" });
  assert.throws(() => productInput({ regular: "300" }, current), { code: "INVALID_PRODUCT" });
  assert.throws(() => productInput({ sellerId: "other" }, current), { code: "INVALID_PRODUCT" });
  const updated = productInput({ tags: "new", discountPrice: "", software: "" }, current);
  assert.deepEqual(updated.tags, ["new"]);
  assert.equal(updated.discountPrice, undefined);
  assert.equal(updated.software, undefined);
  assert.equal(updated.effectivePrice.toNumber(), 35000);
  assert.equal(updated.title, current.title);
});

test("Seller responses hide keys and internal moderation fields", () => {
  const product = {
    ...productInput(fields), _id: new ObjectId(), file: { type: "zip", version: 1, bytes: 4, key: "private" },
    reviewedBy: new ObjectId(), status: "Rejected", rejectionReason: "More detail needed",
  };
  const view = sellerView(product, "Icons", true);
  assert.equal(view.file.key, undefined);
  assert.equal(view.reviewedBy, undefined);
  assert.equal(view.rejectionReason, product.rejectionReason);
  assert.equal(sellerView(product, "Icons").file, undefined);
  const terms = searchTerms(product, "Nexora Studio", "Icons", "zip");
  for (const term of ["studio", "icons", "design", "zip", "original"]) assert.ok(terms.includes(term));
  assert.equal(terms.length, new Set(terms).size);
});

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
