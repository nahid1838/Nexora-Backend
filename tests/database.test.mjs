import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { BSON, Long, ObjectId } from "mongodb";
import { app } from "../src/app.ts";
import { readDatabaseEnv } from "../src/config/env.ts";
import { getDatabase } from "../src/database/client.ts";
import { indexes } from "../src/database/indexes.ts";
import { catalog, missingIndexes, names, prepareCollections, seedCategories } from "../src/database/setup.ts";
import { inTransaction } from "../src/database/transactions.ts";
import { validators } from "../src/database/validators.ts";
import { moneyToNumber, objectId, poisha } from "../src/database/values.ts";

test("missing configuration never connects, concurrent calls share a promise and failures reset it", async () => {
  delete process.env.MONGODB_URI;
  for (const uri of ["", "invalid", "mongodb+srv://cluster.invalid", "mongodb+srv://<user>:<password>@host"]) {
    assert.throws(() => readDatabaseEnv({ MONGODB_DB_NAME: "nexora_dev", MONGODB_URI: uri }));
  }
  const first = getDatabase();
  assert.equal(getDatabase(), first);
  await assert.rejects(first, { code: "DATABASE_UNAVAILABLE" });
  const retry = getDatabase();
  assert.notEqual(retry, first);
  await assert.rejects(retry);
});

test("health stays available while database routes return sanitized errors", async t => {
  delete process.env.MONGODB_URI;
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api/";
  assert.deepEqual(await (await fetch(base + "health")).json(), { status: "ok" });
  for (const path of ["health/ready", "categories"]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.message, "Database unavailable.");
  }
});

test("ObjectId, UTC dates and poisha survive native BSON serialization", () => {
  const id = new ObjectId();
  const at = new Date();
  const bytes = BSON.serialize({ id: objectId(id.toHexString()), at, amount: poisha(1005) });
  const result = BSON.deserialize(bytes, { promoteLongs: false });
  assert.ok(result.id.equals(id));
  assert.deepEqual(result.at, at);
  assert.ok(Long.isLong(result.amount));
  assert.equal(moneyToNumber(result.amount), 1005);
  for (const invalid of [-1, 0.5, NaN, 2 ** 53]) assert.throws(() => poisha(invalid));
  assert.throws(() => moneyToNumber(Long.MAX_VALUE));
  assert.throws(() => objectId("bad"));
});

test("six strict base shapes, 31 planned indexes and compatible adapter email reuse", () => {
  assert.deepEqual(names, ["users", "categories", "products", "sellerApplications", "orders", "reviews"]);
  assert.equal(Object.values(indexes).flat().length, 31);
  for (const name of names) {
    const validator = validators[name];
    assert.equal(validator.$jsonSchema.properties._id.bsonType, "objectId");
    assert.deepEqual(BSON.deserialize(BSON.serialize(validator)), validator);
    assert.deepEqual(missingIndexes(name, indexes[name]), []);
  }
  assert.equal(missingIndexes("users", [{ name: "adapter", key: { email: 1 }, unique: true }]).length, 2);
  assert.throws(() => missingIndexes("users", [{ key: { email: 1 } }]));
  assert.throws(() => missingIndexes("sellerApplications", [{ key: { buyerId: 1 }, unique: true }]));
});

test("setup reruns without additional writes and refuses changed validation", async () => {
  const inventory = [];
  const keys = new Map();
  const fake = {
    listCollections: () => ({ toArray: async () => inventory }),
    createCollection(name, options) {
      inventory.push({ name, type: "collection", options: structuredClone(options) });
      keys.set(name, []);
    },
    collection: name => ({
      listIndexes: () => ({ toArray: async () => keys.get(name) }),
      createIndexes: specs => keys.get(name).push(...specs),
    }),
  };
  await assert.rejects(prepareCollections(fake, true));
  await prepareCollections(fake);
  await prepareCollections(fake);
  await prepareCollections(fake, true);
  assert.equal(inventory.length, 6);
  assert.equal([...keys.values()].flat().length, 29);
  inventory[0].options.validationAction = "warn";
  await assert.rejects(prepareCollections(fake), /validation/);
});

test("seed upserts by slug preserve prior edits", async () => {
  const records = new Map();
  const fake = { updateOne({ slug }, update, options) {
    assert.ok(options.upsert);
    assert.deepEqual(Object.keys(update), ["$setOnInsert"]);
    if (!records.has(slug)) records.set(slug, update.$setOnInsert);
  } };
  await seedCategories(fake);
  records.get(catalog[0][1]).active = false;
  await seedCategories(fake);
  assert.equal(records.size, 6);
  assert.equal(records.get(catalog[0][1]).active, false);
});

test("transaction wrapper forwards the session and closes it on success or failure", async () => {
  let closed = 0;
  const session = {
    withTransaction(work, options) {
      assert.equal(options.writeConcern.w, "majority");
      return work(this);
    },
    endSession() { closed++; },
  };
  const client = { startSession: () => session };
  assert.equal(await inTransaction(client, async s => s), session);
  await assert.rejects(inTransaction(client, async () => { throw new Error("abort"); }), /abort/);
  assert.equal(closed, 2);
});
