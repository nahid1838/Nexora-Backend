import { isDeepStrictEqual } from "node:util";
import type { Db, Document, IndexDescription } from "mongodb";
import type { CollectionName, Marketplace } from "./collections.js";
import { indexes } from "./indexes.js";
import { validators } from "./validators.js";

export const names = Object.keys(indexes) as CollectionName[];

export const catalog = [
  ["Website Templates", "website-templates"],
  ["UI Kits & Design", "ui-kits-design"],
  ["Source Code & Scripts", "source-code-scripts"],
  ["Graphics & Illustrations", "graphics-illustrations"],
  ["E-books & Assets", "e-books-assets"],
  ["Presentation Templates", "presentation-templates"],
] as const;

export async function seedCategories(categories: Marketplace["categories"]) {
  const now = new Date();
  for (const [index, [name, slug]] of catalog.entries()) {
    await categories.updateOne({ slug }, {
      $setOnInsert: { name, slug, displayOrder: index + 1, active: true, createdAt: now, updatedAt: now },
    }, { upsert: true });
  }
}

// Compare ordered keys and constraints, independent of the adapter's index name.
export function missingIndexes(name: CollectionName, existing: Document[]) {
  return indexes[name].filter(expected => {
    const sameKey = existing.find(index =>
      JSON.stringify(index.key) === JSON.stringify(expected.key));
    if (!sameKey) return true;
    if (Boolean(sameKey.unique) !== Boolean(expected.unique) || sameKey.sparse ||
        sameKey.collation || sameKey.hidden || sameKey.expireAfterSeconds !== undefined ||
        !isDeepStrictEqual(sameKey.partialFilterExpression, expected.partialFilterExpression)) {
      throw new Error("Incompatible index on " + name);
    }
    return false;
  });
}

export async function prepareCollections(db: Db, verifyOnly = false) {
  const inventory = await db.listCollections({}, { nameOnly: false }).toArray();
  for (const name of names) {
    const existing = inventory.find(item => item.name === name);
    const validator = validators[name];
    if (!existing) {
      if (verifyOnly) throw new Error("Missing collection");
      await db.createCollection(name, { validator });
    } else if (existing.type !== "collection" ||
        !isDeepStrictEqual(existing.options?.validator, validator) ||
        (existing.options?.validationLevel ?? "strict") !== "strict" ||
        (existing.options?.validationAction ?? "error") !== "error") {
      throw new Error("Review existing validation on " + name);
    }
    const collection = db.collection(name);
    const missing: IndexDescription[] = missingIndexes(name, await collection.listIndexes().toArray());
    if (missing.length) {
      if (verifyOnly) throw new Error("Missing indexes");
      await collection.createIndexes(missing);
    }
  }
}
