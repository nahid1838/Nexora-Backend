import test from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { privateStorage } from "../src/integrations/storage/supabase.ts";
import { validateZip, zipPolicy } from "../src/modules/products/zip.ts";
import { savePrivateFile, signedDownload } from "../src/modules/products/private-file.ts";
import { beginUpload, takeUpload } from "../src/modules/products/staged-upload.ts";

// Three tiny in-memory ZIP fixtures containing "Test data" under different names.
const valid = Buffer.from("UEsDBBQAAAAIALaxk10RLPlRCwAAAAkAAAAJAAAAaGVsbG8udHh0C0ktLlFISSxJBABQSwECFAAUAAAACAC2sZNdESz5UQsAAAAJAAAACQAAAAAAAAAAAAAAAAAAAAAAaGVsbG8udHh0UEsFBgAAAAABAAEANwAAADIAAAAAAA==", "base64");
const traversal = Buffer.from("UEsDBBQAAAAIALaxk10RLPlRCwAAAAkAAAAKAAAALi4vYmFkLnR4dAtJLS5RSEksSQQAUEsBAhQAFAAAAAgAtrGTXREs+VELAAAACQAAAAoAAAAAAAAAAAAAAAAAAAAAAC4uL2JhZC50eHRQSwUGAAAAAAEAAQA4AAAAMwAAAAAA", "base64");
const executable = Buffer.from("UEsDBBQAAAAIALaxk10RLPlRCwAAAAkAAAAIAAAAZGVtby5leGULSS0uUUhJLEkEAFBLAQIUABQAAAAIALaxk10RLPlRCwAAAAkAAAAIAAAAAAAAAAAAAAAAAAAAAABkZW1vLmV4ZVBLBQYAAAAAAQABADYAAAAxAAAAAAA=", "base64");
const file = { originalname: "asset.zip", mimetype: "application/zip", buffer: valid };

test("ZIP checks match extension, media type, signature, contents, paths and measured size", async () => {
  assert.deepEqual(await validateZip(file), { bytes: valid.length, type: "zip" });
  assert.equal(zipPolicy.maxBytes, 5 * 1024 * 1024);
  const corrupt = Buffer.from(valid);
  corrupt[41] ^= 1;
  for (const buffer of [Buffer.from("fake"), valid.subarray(0, 64), traversal, executable, corrupt]) {
    await assert.rejects(validateZip({ ...file, buffer }), { code: "INVALID_ZIP" });
  }
  await assert.rejects(validateZip({ ...file, mimetype: "text/plain" }), { status: 422 });
  await assert.rejects(validateZip({ ...file, buffer: Buffer.alloc(zipPolicy.maxBytes + 1) }), { status: 413 });
});

test("Supabase requires settings and a confirmed private bucket before writing or signing", async () => {
  await assert.rejects(privateStorage({}), { status: 503 });
  const settings = {
    SUPABASE_URL: "https://fixture.supabase.co", SUPABASE_SECRET_KEY: "test-only", SUPABASE_PRIVATE_BUCKET: "private",
  };
  const reply = data => Response.json(data);
  await assert.rejects(privateStorage(settings, async () => reply({ id: "private", public: true })), { status: 503 });
  const calls = [];
  const storage = await privateStorage(settings, async (input, init) => {
    const path = new URL(input).pathname;
    calls.push(path);
    if (path.endsWith("/bucket/private")) return reply({ id: "private", public: false });
    if (path.includes("/object/sign/")) {
      assert.equal(JSON.parse(init.body).expiresIn, 60);
      return reply({ signedURL: "/object/sign/private/sample.zip?token=test" });
    }
    if (init.method === "DELETE") return reply([]);
    assert.equal(new Headers(init.headers).get("x-upsert"), "false");
    return reply({ Key: "private/sample.zip" });
  });
  await assert.rejects(storage.signUpload("sample.zip", zipPolicy.maxBytes), { code: "UPLOAD_LIMIT_REQUIRED" });
  await storage.put("sample.zip", valid);
  assert.match(await storage.sign("sample.zip"), /object\/sign\/private\/sample.zip/);
  await storage.remove("sample.zip");
  assert.equal(calls.length, 4);
});

test("direct uploads use seller-specific staging and return bytes for ZIP validation", async () => {
  const seller = new ObjectId();
  let key;
  let removed;
  const connect = async () => ({
    signUpload(path, limit) {
      assert.equal(limit, zipPolicy.maxBytes);
      key = path;
      return "https://fixture.example/signed";
    },
    readUpload(path) {
      if (path !== key) throw new Error("missing");
      return valid;
    },
    remove(path) { removed = path; },
  });
  const { uploadId } = await beginUpload(seller, connect);
  assert.equal(key, "staging/" + seller + "/" + uploadId + ".zip");
  await assert.rejects(takeUpload(seller, "../x", connect), { status: 422 });
  await assert.rejects(takeUpload(new ObjectId(), uploadId, connect), /missing/);
  assert.equal(removed, undefined);
  const staged = await takeUpload(seller, uploadId, connect);
  assert.deepEqual(await validateZip(staged), { bytes: valid.length, type: "zip" });
  assert.equal(removed, key);
});

const sellerId = new ObjectId();
const buyerId = new ObjectId();
const productId = new ObjectId();
const orderId = new ObjectId();
const db = {
  users: { findOne: async query => query.status === "Active" &&
    (query.role === "Seller" ? sellerId : buyerId).equals(query._id) ? {} : null },
  orders: { findOne: async () => null },
  products: { findOne: async () => null },
};

test("generated keys, metadata, cleanup and protection of previously committed files", async () => {
  const uploaded = [];
  const removed = [];
  const connect = async () => ({
    put: async key => uploaded.push(key),
    remove: async key => removed.push(key),
  });
  const save = (database, write, actor = sellerId) => savePrivateFile(database, actor, file, 1, write, connect);
  await assert.rejects(save(db, () => {}, buyerId), { status: 403 });
  const metadata = await save(db, async value => value);
  assert.deepEqual(Object.keys(metadata).sort(), ["bytes", "key", "type", "version"]);
  assert.equal(metadata.key, uploaded[0]);
  assert.ok(metadata.key.startsWith("products/" + sellerId.toHexString() + "/"));
  assert.ok(!metadata.key.includes("asset.zip"));
  const fail = async () => { throw new Error("save failed"); };
  await assert.rejects(save(db, fail), /save failed/);
  assert.notEqual(uploaded[0], uploaded[1]);
  assert.deepEqual(removed, [uploaded[1]]);
  for (const name of ["orders", "products"]) {
    await assert.rejects(save({ ...db, [name]: { findOne: async () => ({}) } }, fail), /save failed/);
  }
  assert.equal(removed.length, 1);
});

test("sign only the owned, paid order line and never the current product version", async () => {
  const key = "products/" + sellerId.toHexString() + "/12345678-1111-4222-8333-123456789abc.zip";
  const item = { productId, sellerId, privateKey: key, fileVersion: 1 };
  let order = { items: [item] };
  const database = { ...db, orders: { findOne: async query => {
    assert.deepEqual(query, {
      _id: orderId, buyerId, status: "Completed", "payment.status": "Paid", "items.productId": productId,
    });
    return order;
  } } };
  const signed = [];
  const download = (id = buyerId) => signedDownload(database, id, orderId, productId,
    async () => ({ sign: async value => { signed.push(value); return "temporary-url"; } }));
  assert.deepEqual(await download(), { url: "temporary-url", privateKey: key, fileVersion: 1 });
  await assert.rejects(signedDownload(database, buyerId, orderId, productId,
    async () => { throw new Error("sensitive provider error"); }), { status: 503, code: "STORAGE_UNAVAILABLE" });
  await assert.rejects(download(sellerId), { status: 403 });
  for (const invalid of [null, { items: [] }, { items: [{ ...item, privateKey: "../other.zip" }] }]) {
    order = invalid;
    await assert.rejects(download(), { status: 403 });
  }
  assert.deepEqual(signed, [key]);
});
